const HostedGrant = require('../models/HostedGrant');
const HostedRefusal = require('../models/HostedRefusal');
const HostedUsageReport = require('../models/HostedUsageReport');
const PatreonLink = require('../models/PatreonLink');
const Setting = require('../models/Setting');
const TierChange = require('../models/TierChange');
const { DAY_MS, utcDay } = require('../config/time');
const { HOSTED_AI, MICROS_PER_DOLLAR, usageRetentionCutoff } = require('../config/hostedAi');
const { USE_DAYS, WEEK_DAYS, TENURE_RANGES } = require('../config/summary');
const { shiftDay, dayStart, recordedFromIn, medianOf } = require('./summaryPeriods');
const { netChanges } = require('./tierChanges');

/** Past every stored instant. */
const NO_END = '9999';

/** The tenure range from a pledge start to a change, `unknown` with no readable start. */
const tenureOf = (pledgeStart, changedAt) => {
  const start = new Date(pledgeStart ?? NaN);
  const end = new Date(changedAt);
  if (Number.isNaN(start.getTime()) || start > end) return 'unknown';

  // A month after Jan 31 is the last of February, never March.
  const after = (months) => {
    const lastOfMonth = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + months + 1, 0)).getUTCDate();
    return new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + months, Math.min(start.getUTCDate(), lastOfMonth),
      start.getUTCHours(), start.getUTCMinutes(), start.getUTCSeconds(), start.getUTCMilliseconds()));
  };

  return TENURE_RANGES.find(({ months }) => end < after(months))?.range || 'over_12_months';
};

/** The weekly budget of a Tier over `USE_DAYS` at today's setting, in micro-dollars, or null when the Tier has none. */
const budgetReader = () => {
  const tiers = Setting.get(HOSTED_AI)?.tiers || {};
  return (tier) => (tiers[tier]?.budget > 0 ? (USE_DAYS / WEEK_DAYS) * tiers[tier].budget * MICROS_PER_DOLLAR : null);
};

/** The first instant of the `USE_DAYS` that end at `end`. */
const useSince = (end) => new Date(Date.parse(end) - USE_DAYS * DAY_MS).toISOString();

/** Whether usage rows that started at `since` can be gone to the retention sweep. */
const retentionReader = (now) => {
  const retentionDays = Setting.get(HOSTED_AI)?.retentionDays;
  if (!retentionDays) return () => false;
  const cutoff = usageRetentionCutoff(now, retentionDays);
  return (since) => since < cutoff;
};

/**
 * The use figures of each subject over `USE_DAYS` before `end`: usage rows by instant, refusal totals by UTC day
 * through `lastDay`.
 *
 * @returns {Map<string, Object>} Subject to figures; a subject with no row has zeros
 */
const useOf = (subjects, end, lastDay, budgetOf) => {
  const since = useSince(end);
  const names = subjects.map((entry) => entry.subject);
  const { totals, failures, firstTokens, versions } = HostedUsageReport.subjectUse(since, end, names);
  const refusals = HostedRefusal.subjects(utcDay(new Date(since)), lastDay, names);

  return new Map(subjects.map(({ subject, tier }) => {
    const total = totals.find((row) => row.subject === subject);
    const causes = failures.filter((row) => row.subject === subject).map(({ failure, calls }) => ({ failure, calls }))
      .sort((a, b) => b.calls - a.calls || String(a.failure).localeCompare(String(b.failure)));
    const budget = budgetOf(tier);

    return [subject, {
      activeDays: total?.activeDays ?? 0,
      turns: total?.turns ?? 0,
      calls: total?.calls ?? 0,
      failed: causes.reduce((sum, row) => sum + row.calls, 0),
      failures: causes,
      refusals: refusals.filter((row) => row.subject === subject).map(({ code, count }) => ({ code, count }))
        .sort((a, b) => a.code.localeCompare(b.code)),
      firstTokenMedianMs: medianOf(firstTokens.filter((row) => row.subject === subject).map((row) => row.firstTokenMs)),
      budgetShare: budget === null ? null : (total?.costMicros ?? 0) / budget,
      lastActiveDay: total?.lastActiveDay ?? null,
      lastClientVersion: versions.filter((row) => row.subject === subject).at(-1)?.clientVersion ?? null
    }];
  }));
};

/** Whether the account linked to a subject holds a live Grant at the clock; null when the subject has no link. */
const liveGrantOf = (link, now) => (link ? HostedGrant.liveFor(link.userId, now).length > 0 : null);

/** The canceled entries of the recorded days, labeled `c1`, `c2`, ... in the order of their change. */
const entriesOf = (canceled, links, now, pastRetention, budgetOf) => [...canceled]
  .sort((a, b) => a.changedAt.localeCompare(b.changedAt))
  .map((change, index) => {
    const changeDay = utcDay(new Date(change.changedAt));
    const use = pastRetention(useSince(change.changedAt))
      ? null
      : useOf([{ subject: change.subject, tier: change.tierBeforeLast }], change.changedAt, changeDay, budgetOf).get(change.subject);

    return {
      label: `c${index + 1}`,
      tier: change.tierBefore,
      tierAtCancel: change.tierBeforeLast,
      tenure: tenureOf(change.pledgeStartBefore, change.changedAt),
      changeDay,
      liveGrant: liveGrantOf(links.get(change.subject), now),
      use
    };
  });

/**
 * Each subject's Tier at an instant, rebuilt from its current link and the Tier change rows after the instant.
 *
 * @param {Object[]} rows - Every row from some instant on, oldest first
 * @returns {(subject: string, instant: string) => string|null}
 */
const tierReader = (rows, links) => (subject, instant) => {
  const next = rows.find((row) => row.subject === subject && row.changed_at >= instant);
  return next ? next.tier_before : links.get(subject)?.tier ?? null;
};

/** The medians per cause or code over every subject, zeros counted, for each key any subject has. */
const keyedMedians = (figures, field, key, value) => {
  const keys = [...new Set(figures.flatMap((use) => use[field].map((row) => row[key])))]
    .sort((a, b) => String(a).localeCompare(String(b)));
  return keys.map((name) => ({
    [key]: name,
    [value]: medianOf(figures.map((use) => use[field].find((row) => row[key] === name)?.[value] ?? 0))
  }));
};

/** The baseline: subjects that kept a Tier through the week, their figures as medians over those that made a call. */
const baselineOf = ({ to }, weekStart, weekEnd, rows, links, budgetOf) => {
  const tierAt = tierReader(rows, links);
  const lapsed = new Set(rows.filter((row) => row.changed_at < weekEnd && row.tier_after === null).map((row) => row.subject));
  const kept = [...new Set([...links.keys(), ...rows.map((row) => row.subject)])]
    .filter((subject) => !lapsed.has(subject) && tierAt(subject, weekStart) !== null && tierAt(subject, weekEnd) !== null)
    .map((subject) => ({ subject, tier: tierAt(subject, weekEnd) }));

  const use = useOf(kept, weekEnd, to, budgetOf);
  const callers = kept.map(({ subject }) => use.get(subject)).filter((figures) => figures.calls > 0);
  const median = (field) => medianOf(callers.map((figures) => figures[field]));
  const versions = new Map();
  for (const { lastClientVersion } of callers) versions.set(lastClientVersion, (versions.get(lastClientVersion) || 0) + 1);

  return {
    subjects: callers.length,
    noCalls: kept.length - callers.length,
    activeDays: median('activeDays'),
    turns: median('turns'),
    calls: median('calls'),
    failed: median('failed'),
    failures: keyedMedians(callers, 'failures', 'failure', 'calls'),
    refusals: keyedMedians(callers, 'refusals', 'code', 'count'),
    firstTokenMedianMs: median('firstTokenMedianMs'),
    budgetShare: median('budgetShare'),
    daysSinceLastActive: medianOf(callers.map((figures) => (Date.parse(to) - Date.parse(figures.lastActiveDay)) / DAY_MS)),
    clientVersions: [...versions].map(([version, subjects]) => ({ version, subjects }))
      .sort((a, b) => b.subjects - a.subjects || String(a.version).localeCompare(String(b.version)))
  };
};

/**
 * The week's canceled supporters, each with its use in the 14 days before its change, and the baseline of the
 * supporters who stayed. Null with no recorded day in the week.
 *
 * @param {{ from: string, to: string }} week - The week's days
 * @param {string|null} firstDay - The first recorded day
 * @param {Date} now - The clock
 * @returns {Object|null}
 */
const canceledSupportersOf = (week, firstDay, now) => {
  const recordedFrom = recordedFromIn(week, firstDay);
  if (!recordedFrom) return null;

  const weekStart = dayStart(week.from);
  const weekEnd = dayStart(shiftDay(week.to, 1));
  const rows = TierChange.between(dayStart(recordedFrom), NO_END);
  const links = new Map(PatreonLink.subjects().map((link) => [link.subject, link]));
  const pastRetention = retentionReader(now);
  const budgetOf = budgetReader();

  const canceled = netChanges(rows.filter((row) => row.changed_at < weekEnd)).filter((change) => change.kind === 'canceled');
  const entries = entriesOf(canceled, links, now, pastRetention, budgetOf);
  const fullyRecorded = recordedFrom === week.from;

  return {
    count: entries.length,
    refusalsWithoutSubject: pastRetention(weekStart) ? null : HostedRefusal.withoutSubject(week.from, week.to),
    entries,
    baseline: fullyRecorded && !pastRetention(useSince(weekEnd))
      ? baselineOf(week, weekStart, weekEnd, rows, links, budgetOf)
      : null
  };
};

/**
 * The links in `pending_cancel` now, labeled `p1`, `p2`, ... by Paid-through date, each with its use in the 14 days
 * before the week's end. Null with no recorded day in the week.
 *
 * @param {{ from: string, to: string }} week - The week's days
 * @param {string|null} firstDay - The first recorded day
 * @param {Date} now - The clock
 * @returns {{ count: number, entries: Object[] }|null}
 */
const pendingCancelsOf = (week, firstDay, now) => {
  if (!recordedFromIn(week, firstDay)) return null;

  const weekEnd = dayStart(shiftDay(week.to, 1));
  const links = PatreonLink.pendingCancels();
  const use = retentionReader(now)(useSince(weekEnd)) ? null : useOf(links, weekEnd, week.to, budgetReader());
  const entries = links.map((link, index) => ({
    label: `p${index + 1}`,
    tier: link.tier,
    tenure: tenureOf(link.pledgeStart, weekEnd),
    paidThroughDay: link.paidThrough,
    use: use?.get(link.subject) ?? null
  }));

  return { count: entries.length, entries };
};

module.exports = { canceledSupportersOf, pendingCancelsOf, tenureOf };
