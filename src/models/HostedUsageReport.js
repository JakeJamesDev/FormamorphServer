const db = require('../config/db');

/** A subject's tier on its latest call: the tier its budget now comes from, after any upgrade or downgrade. */
const LATEST_TIER = `(
  SELECT latest.tier FROM hosted_usage latest WHERE latest.subject = hosted_usage.subject
  ORDER BY latest.started_at DESC, latest.id DESC LIMIT 1
) AS tier`;

/** The first row that recorded a client version. Null before any did, which leaves the client reads empty. */
const TRACKED_FROM = '(SELECT MIN(started_at) FROM hosted_usage WHERE client_version IS NOT NULL)';

/** Past every stored instant, for a read with no end. */
const NO_END = '9999';

/**
 * Whole-service sums over the Formamorph AI usage rows, for the admin report and the Summary.
 *
 * Every read counts every row in its range, so its cost matches the day's spend and the provider's bill.
 */
const HostedUsageReport = {
  /** Sums per UTC day from `since`, inclusive, to `before`, exclusive. */
  days: (since, before = NO_END) => db.prepare(`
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

  totals: (since) => db.prepare(`
    SELECT COUNT(*) AS calls, COUNT(DISTINCT turn_id) AS turns, COUNT(DISTINCT subject) AS accounts,
      COALESCE(SUM(cost_micros), 0) AS costMicros, COALESCE(SUM(status = 'error'), 0) AS failed,
      COALESCE(SUM(prompt_tokens), 0) AS promptTokens, COALESCE(SUM(cached_tokens), 0) AS cachedTokens
    FROM hosted_usage WHERE started_at >= ?
  `).get(since),

  promptTypes: (since) => db.prepare(`
    SELECT prompt_type AS promptType, COUNT(*) AS calls, SUM(cost_micros) AS costMicros,
      AVG(prompt_tokens) AS avgPromptTokens, AVG(output_tokens) AS avgOutputTokens,
      COALESCE(SUM(prompt_tokens), 0) AS promptTokens, COALESCE(SUM(cached_tokens), 0) AS cachedTokens,
      COALESCE(SUM(status = 'error'), 0) AS failed
    FROM hosted_usage WHERE started_at >= ? GROUP BY prompt_type ORDER BY costMicros DESC
  `).all(since),

  /** Every stream that produced output: the rows the speed figures come from. */
  timings: (since) => db.prepare(`
    SELECT prompt_type AS promptType, first_token_ms AS firstTokenMs, max_gap_ms AS maxGapMs,
      output_tokens AS outputTokens, duration_ms AS durationMs
    FROM hosted_usage WHERE started_at >= ? AND first_token_ms IS NOT NULL
  `).all(since),

  endings: (since) => db.prepare(`
    SELECT status, COUNT(*) AS calls FROM hosted_usage WHERE started_at >= ? GROUP BY status ORDER BY calls DESC
  `).all(since),

  failures: (since) => db.prepare(`
    SELECT failure, COUNT(*) AS calls FROM hosted_usage
    WHERE started_at >= ? AND failure IS NOT NULL GROUP BY failure ORDER BY calls DESC
  `).all(since),

  /** Sums per the tier on each row, from `since`, inclusive, to `before`, exclusive. */
  tiers: (since, before = NO_END) => db.prepare(`
    SELECT tier, COUNT(DISTINCT subject) AS active, COUNT(DISTINCT turn_id) AS turns, SUM(cost_micros) AS costMicros
    FROM hosted_usage WHERE started_at >= ? AND started_at < ? GROUP BY tier
  `).all(since, before),

  /** One row per spend subject, costliest first, with its latest tier. The caller keeps `subject` out of its reply. */
  subjects: (since) => db.prepare(`
    SELECT subject, ${LATEST_TIER}, COUNT(DISTINCT turn_id) AS turns, SUM(cost_micros) AS costMicros
    FROM hosted_usage WHERE started_at >= ? GROUP BY subject ORDER BY costMicros DESC, subject
  `).all(since),

  /** What each subject spent against its allowance since an instant, stopped attempts left out, with its latest tier. */
  allowanceSpend: (since) => db.prepare(`
    SELECT subject, ${LATEST_TIER}, SUM(cost_micros) AS costMicros
    FROM hosted_usage WHERE started_at >= ? AND stopped = 0 GROUP BY subject
  `).all(since),

  slowest: (since, limit) => db.prepare(`
    SELECT started_at AS startedAt, prompt_type AS promptType, first_token_ms AS firstTokenMs, max_gap_ms AS maxGapMs,
      output_tokens AS outputTokens, duration_ms AS durationMs, status, failure
    FROM hosted_usage WHERE started_at >= ? AND (first_token_ms IS NOT NULL OR max_gap_ms IS NOT NULL)
    ORDER BY MAX(COALESCE(first_token_ms, 0), COALESCE(max_gap_ms, 0)) DESC, id DESC LIMIT ?
  `).all(since, limit),

  /**
   * Reservation against settled cost per prompt type. Only rows the provider priced and that kept their reply,
   * since a swept or estimated cost is the reservation itself.
   */
  reservations: (since) => db.prepare(`
    SELECT prompt_type AS promptType, COUNT(*) AS calls, SUM(reserve_micros) AS reserveMicros, SUM(cost_micros) AS costMicros
    FROM hosted_usage
    WHERE started_at >= ? AND status = 'ok' AND cost_source = 'upstream' AND stopped = 0 AND reserve_micros IS NOT NULL
    GROUP BY prompt_type ORDER BY reserveMicros DESC
  `).all(since),

  /** Rows from the first versioned row on, so rows from before versions were recorded stay out. */
  clients: (since) => db.prepare(`
    SELECT client_version AS clientVersion, COUNT(*) AS calls, COUNT(DISTINCT turn_id) AS turns, SUM(cost_micros) AS costMicros
    FROM hosted_usage WHERE started_at >= MAX(?, ${TRACKED_FROM}) GROUP BY client_version ORDER BY calls DESC
  `).all(since),

  /**
   * Closed turns with no narration call, under the version of each turn's first row. A turn is judged on all
   * its rows and counts only when its first row is in range, so the range edge never changes the verdict.
   */
  turnsWithoutNarration: (since) => db.prepare(`
    WITH turns AS (
      SELECT MIN(id) AS firstId FROM hosted_usage GROUP BY subject, turn_id
      HAVING SUM(status = 'open') = 0 AND SUM(prompt_type IS 'narration') = 0
    )
    SELECT first.client_version AS clientVersion, COUNT(*) AS turns
    FROM turns JOIN hosted_usage AS first ON first.id = turns.firstId
    WHERE first.started_at >= MAX(?, ${TRACKED_FROM}) GROUP BY first.client_version
  `).all(since),

  /** Distinct subjects per UTC day since an instant. */
  accountDays: (since) => db.prepare(`
    SELECT substr(started_at, 1, 10) AS day, COUNT(DISTINCT subject) AS count
    FROM hosted_usage WHERE started_at >= ? GROUP BY day
  `).all(since),

  /** Distinct subjects since an instant. */
  accountsSince: (since) => db.prepare('SELECT COUNT(DISTINCT subject) AS count FROM hosted_usage WHERE started_at >= ?').get(since).count,

  /** Accounts holding a Patreon tier or a live grant, for the entitlement count. */
  entitledCandidates: (now) => db.prepare(`
    SELECT user_id AS userId FROM patreon_links WHERE tier IS NOT NULL
    UNION SELECT user_id FROM hosted_grants WHERE revoked_at IS NULL AND ends_at > ?
  `).all(now).map((row) => row.userId)
};

module.exports = HostedUsageReport;
