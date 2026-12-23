const HostedUsageReport = require('../models/HostedUsageReport');
const { DAY_MS } = require('../config/time');

/**
 * One read of the usage rows that fills every figure the usage report takes from them.
 *
 * The report covers the range and the budget week at once, so each row is tested against both. The rows come
 * in id order. The account counts reach back to the start of the month, so they come from an index instead.
 */

const entry = (map, key, make) => {
  if (!map.has(key)) map.set(key, make());
  return map.get(key);
};

/** Ascending, then null: the order a list keeps where its counts tie. */
const compareKeys = (a, b) => {
  if (a === b) return 0;
  if (a === null || b === null) return a === null ? 1 : -1;
  return a < b ? -1 : 1;
};

/** The groups as rows in key order. */
const listed = (map, toRow) => [...map].sort(([a], [b]) => compareKeys(a, b)).map(([key, value]) => toRow(key, value));

const mostFirst = (rows, field) => rows.sort((a, b) => b[field] - a[field]);

/** Calls and cost, with the distinct turns and subjects behind them. */
const tally = () => ({ calls: 0, costMicros: 0, turns: new Set(), subjects: new Set() });

const count = (group, row) => {
  group.calls += 1;
  group.costMicros += row.costMicros;
  group.turns.add(row.turnId);
  group.subjects.add(row.subject);
};

const promptTypeGroup = () => ({
  calls: 0, costMicros: 0, failed: 0, promptTokens: 0, cachedTokens: 0, outputTokens: 0, prompted: 0, answered: 0, timings: []
});

const countPromptType = (group, row) => {
  group.calls += 1;
  group.costMicros += row.costMicros;
  if (row.status === 'error') group.failed += 1;
  if (row.promptTokens !== null) group.prompted += 1;
  if (row.outputTokens !== null) group.answered += 1;
  group.promptTokens += row.promptTokens ?? 0;
  group.cachedTokens += row.cachedTokens ?? 0;
  group.outputTokens += row.outputTokens ?? 0;
  if (row.firstTokenMs !== null) {
    group.timings.push({ firstTokenMs: row.firstTokenMs, maxGapMs: row.maxGapMs, outputTokens: row.outputTokens, durationMs: row.durationMs });
  }
};

const promptTypeRow = (promptType, { outputTokens, prompted, answered, ...group }) => ({
  promptType,
  ...group,
  avgPromptTokens: prompted ? group.promptTokens / prompted : null,
  avgOutputTokens: answered ? outputTokens / answered : null
});

/** Only rows the provider priced and that kept their reply, since a swept or estimated cost is the reservation itself. */
const pricedReservation = (row) => row.status === 'ok' && row.costSource === 'upstream' && row.stopped === 0 && row.reserveMicros !== null;

const worstWait = (row) => Math.max(row.firstTokenMs ?? 0, row.maxGapMs ?? 0);

/** Keep the `limit` calls with the longest waits, the later call first where two tie. */
const keepSlowest = (slowest, row, limit) => {
  if (row.firstTokenMs === null && row.maxGapMs === null) return;
  if (slowest.length === limit && worstWait(row) < worstWait(slowest[limit - 1])) return;
  slowest.push(row);
  slowest.sort((a, b) => worstWait(b) - worstWait(a) || b.id - a.id);
  slowest.length = Math.min(slowest.length, limit);
};

/** A subject's week. `allowanceMicros` leaves out stopped attempts, and is null with nothing else. */
const countSubject = (group, row) => {
  group.turns.add(row.turnId);
  group.costMicros += row.costMicros;
  if (row.stopped === 0) group.allowanceMicros = (group.allowanceMicros ?? 0) + row.costMicros;
  // The latest call's tier: the one the budget now comes from, after any upgrade or downgrade.
  if (row.startedAt >= group.latestAt) {
    group.latestAt = row.startedAt;
    group.tier = row.tier;
  }
};

/** How far before the read a turn may have begun. The turn time limit is minutes. */
const TURN_REACH_MS = DAY_MS;

const turnKey = ({ subject, turnId }) => `${subject}\0${turnId}`;

/**
 * Closed turns with no narration call, per client version of each turn's first row. A turn is judged on all
 * its rows and counts only when its first row is in range, so the range edge never changes the verdict.
 */
const quietTurns = (turns, clientsFrom, firstId, from) => {
  const quiet = [...turns.values()].flatMap((own) => [...own.values()].filter((turn) => !turn.ruledOut && turn.startedAt >= clientsFrom));
  // A turn that began before the pass has its first row there, out of range.
  const reach = new Date(Date.parse(from) - TURN_REACH_MS).toISOString();
  const began = new Set(HostedUsageReport.turnsBefore(firstId, reach, quiet.map((turn) => turn.turnId)).map(turnKey));
  const versions = new Map();
  for (const turn of quiet) {
    if (!began.has(turnKey(turn))) versions.set(turn.clientVersion, (versions.get(turn.clientVersion) || 0) + 1);
  }

  return versions;
};

/**
 * Read every figure the report takes from the usage rows. All spans are open-ended.
 *
 * @param {Object} spans - ISO instants, inclusive
 * @param {string} spans.since - Start of the report's range
 * @param {string} spans.week - Start of the budget week, for `tiers` and `subjects`
 * @param {string} spans.month - Start of the calendar month, for `monthAccounts`, a UTC midnight
 * @param {string} spans.accountDaysFrom - Start of `accountDays`, a UTC midnight no later than `month`
 * @param {number} slowestLimit - How many of the slowest calls to keep
 * @returns {Object} Sums per day, prompt type, tier, subject and client version
 */
const readUsage = ({ since, week, month, accountDaysFrom }, slowestLimit) => {
  const from = since < week ? since : week;
  const firstId = HostedUsageReport.firstIdSince(from);
  // Rows from before versions were recorded stay out of the client figures. Null leaves them empty.
  const trackedFrom = HostedUsageReport.trackedFrom();
  const clientsFrom = trackedFrom !== null && trackedFrom < since ? since : trackedFrom;

  const totals = tally();
  const [days, promptTypes, endings, failures, reservations, clients, turns, tiers, subjects] = Array.from({ length: 9 }, () => new Map());
  const slowest = [];

  for (const row of firstId === null ? [] : HostedUsageReport.callsFrom(firstId)) {
    const day = row.startedAt.slice(0, 10);

    if (clientsFrom !== null) {
      // Nested, since two subjects may send the same turn id, and one joined key per row is slow to build.
      const turn = entry(entry(turns, row.subject, () => new Map()), row.turnId, () => ({
        subject: row.subject, turnId: row.turnId, startedAt: row.startedAt, clientVersion: row.clientVersion, ruledOut: false
      }));
      if (row.status === 'open' || row.promptType === 'narration') turn.ruledOut = true;
      if (row.startedAt >= clientsFrom) count(entry(clients, row.clientVersion, tally), row);
    }
    if (row.startedAt >= week) {
      count(entry(tiers, row.tier, tally), row);
      countSubject(entry(subjects, row.subject, () => ({ tier: null, latestAt: '', turns: new Set(), costMicros: 0, allowanceMicros: null })), row);
    }

    if (row.startedAt >= since) {
      count(totals, row);
      count(entry(days, day, tally), row);
      countPromptType(entry(promptTypes, row.promptType, promptTypeGroup), row);
      endings.set(row.status, (endings.get(row.status) || 0) + 1);
      if (row.failure !== null) failures.set(row.failure, (failures.get(row.failure) || 0) + 1);
      keepSlowest(slowest, row, slowestLimit);
      if (pricedReservation(row)) {
        const group = entry(reservations, row.promptType, () => ({ calls: 0, reserveMicros: 0, costMicros: 0 }));
        group.calls += 1;
        group.reserveMicros += row.reserveMicros;
        group.costMicros += row.costMicros;
      }
    }
  }

  const accountDays = new Map();
  const monthAccounts = new Set();
  for (const { subject, day } of HostedUsageReport.subjectDays(accountDaysFrom)) {
    accountDays.set(day, (accountDays.get(day) || 0) + 1);
    if (day >= month.slice(0, 10)) monthAccounts.add(subject);
  }

  const quiet = clientsFrom === null || firstId === null ? new Map() : quietTurns(turns, clientsFrom, firstId, from);
  const typeRows = listed(promptTypes, promptTypeRow);
  const sumTypes = (field) => typeRows.reduce((sum, row) => sum + row[field], 0);

  return {
    totals: {
      calls: totals.calls, turns: totals.turns.size, accounts: totals.subjects.size, costMicros: totals.costMicros,
      failed: sumTypes('failed'), promptTokens: sumTypes('promptTokens'), cachedTokens: sumTypes('cachedTokens')
    },
    days: listed(days, (day, group) => ({
      day, calls: group.calls, turns: group.turns.size, accounts: group.subjects.size, costMicros: group.costMicros
    })),
    promptTypes: mostFirst(typeRows, 'costMicros'),
    endings: mostFirst(listed(endings, (status, calls) => ({ status, calls })), 'calls'),
    failures: mostFirst(listed(failures, (failure, calls) => ({ failure, calls })), 'calls'),
    slowest,
    reservations: mostFirst(listed(reservations, (promptType, group) => ({ promptType, ...group })), 'reserveMicros'),
    clients: mostFirst(listed(clients, (clientVersion, group) => ({
      clientVersion, calls: group.calls, turns: group.turns.size, costMicros: group.costMicros,
      turnsWithoutNarration: quiet.get(clientVersion) || 0
    })), 'calls'),
    tiers: listed(tiers, (tier, group) => ({
      tier, active: group.subjects.size, turns: group.turns.size, costMicros: group.costMicros
    })),
    subjects: mostFirst(listed(subjects, (subject, group) => ({
      subject, tier: group.tier, turns: group.turns.size, costMicros: group.costMicros, allowanceMicros: group.allowanceMicros
    })), 'costMicros'),
    accountDays,
    monthAccounts: monthAccounts.size
  };
};

module.exports = { readUsage };
