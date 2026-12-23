const db = require('../config/db');

/**
 * Reads over the Formamorph AI usage rows: sums for the Summary, and the rows behind the admin report.
 *
 * Every sum counts every row in its range, so its cost matches the day's spend and the provider's bill.
 */
const HostedUsageReport = {
  /** Sums per UTC day from `since`, inclusive, to `before`, exclusive. */
  days: (since, before) => db.prepare(`
    SELECT substr(started_at, 1, 10) AS day, COUNT(*) AS calls, COUNT(DISTINCT turn_id) AS turns,
      COUNT(DISTINCT subject) AS accounts, SUM(cost_micros) AS costMicros
    FROM hosted_usage WHERE started_at >= ? AND started_at < ? GROUP BY day ORDER BY day
  `).all(since, before),

  /** Failed calls per UTC day and cause in the same range. A failed call with no recorded cause has a null one. */
  failureDays: (since, before) => db.prepare(`
    SELECT substr(started_at, 1, 10) AS day, failure, COUNT(*) AS calls
    FROM hosted_usage WHERE started_at >= ? AND started_at < ? AND status = 'error'
    GROUP BY day, failure ORDER BY day, calls DESC, failure
  `).all(since, before),

  /**
   * Usage per Spend subject in a range, for the named subjects only.
   *
   * @param {string} since - ISO, inclusive
   * @param {string} before - ISO, exclusive
   * @param {string[]} subjects - Spend subjects
   * @returns {{ totals: Object[], failures: Object[], firstTokens: Object[], versions: Object[] }} `versions`
   *   holds each row with a client version, oldest first
   */
  subjectUse: (since, before, subjects) => {
    const range = 'started_at >= ? AND started_at < ? AND subject IN (SELECT value FROM json_each(?))';
    const args = [since, before, JSON.stringify(subjects)];

    return {
      totals: db.prepare(`
        SELECT subject, COUNT(*) AS calls, COUNT(DISTINCT turn_id) AS turns,
          COUNT(DISTINCT substr(started_at, 1, 10)) AS activeDays, MAX(substr(started_at, 1, 10)) AS lastActiveDay,
          COALESCE(SUM(CASE WHEN stopped = 0 THEN cost_micros END), 0) AS costMicros
        FROM hosted_usage WHERE ${range} GROUP BY subject
      `).all(...args),
      failures: db.prepare(`
        SELECT subject, failure, COUNT(*) AS calls FROM hosted_usage WHERE ${range} AND status = 'error' GROUP BY subject, failure
      `).all(...args),
      firstTokens: db.prepare(`
        SELECT subject, first_token_ms AS firstTokenMs FROM hosted_usage WHERE ${range} AND first_token_ms IS NOT NULL
      `).all(...args),
      versions: db.prepare(`
        SELECT subject, client_version AS clientVersion FROM hosted_usage WHERE ${range} AND client_version IS NOT NULL
        ORDER BY started_at, id
      `).all(...args)
    };
  },

  /** The first row's id since an instant, or null with none. */
  firstIdSince: (since) => db.prepare('SELECT MIN(id) FROM hosted_usage WHERE started_at >= ?').pluck().get(since),

  /** When the first row with a client version started, or null before any did. */
  trackedFrom: () => db.prepare('SELECT MIN(started_at) FROM hosted_usage WHERE client_version IS NOT NULL').pluck().get(),

  /** Every row from an id on, in id order, one at a time. The connection runs nothing else until the read ends. */
  callsFrom: (firstId) => db.prepare(`
    SELECT id, subject, turn_id AS turnId, tier, prompt_type AS promptType, client_version AS clientVersion,
      started_at AS startedAt, status, stopped, failure, cost_micros AS costMicros, cost_source AS costSource,
      reserve_micros AS reserveMicros, prompt_tokens AS promptTokens, cached_tokens AS cachedTokens,
      output_tokens AS outputTokens, duration_ms AS durationMs, first_token_ms AS firstTokenMs, max_gap_ms AS maxGapMs
    FROM hosted_usage WHERE id >= ? ORDER BY id
  `).iterate(firstId),

  /** Each subject's days with a call, from an instant on. The index holds both columns, so no row is read. */
  subjectDays: (since) => db.prepare(`
    SELECT DISTINCT subject, substr(started_at, 1, 10) AS day
    FROM hosted_usage INDEXED BY idx_hosted_usage_subject WHERE started_at >= ?
  `).all(since),

  /** Which of the named turns have a row before an id, looking back to `since`. */
  turnsBefore: (firstId, since, turnIds) => db.prepare(`
    SELECT DISTINCT subject, turn_id AS turnId FROM hosted_usage
    WHERE id < ? AND started_at >= ? AND turn_id IN (SELECT value FROM json_each(?))
  `).all(firstId, since, JSON.stringify(turnIds)),

  /** Sums per the tier on each row, from `since`, inclusive, to `before`, exclusive. */
  tiers: (since, before) => db.prepare(`
    SELECT tier, COUNT(DISTINCT subject) AS active, COUNT(DISTINCT turn_id) AS turns, SUM(cost_micros) AS costMicros
    FROM hosted_usage WHERE started_at >= ? AND started_at < ? GROUP BY tier
  `).all(since, before),

  /** Accounts holding a Patreon tier or a live grant, for the entitlement count. */
  entitledCandidates: (now) => db.prepare(`
    SELECT user_id AS userId FROM patreon_links WHERE tier IS NOT NULL
    UNION SELECT user_id FROM hosted_grants WHERE revoked_at IS NULL AND ends_at > ?
  `).all(now).map((row) => row.userId)
};

module.exports = HostedUsageReport;
