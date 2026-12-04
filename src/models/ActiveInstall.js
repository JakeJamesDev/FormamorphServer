const crypto = require('crypto');
const db = require('../config/db');

/**
 * The Daily Send's live rows (a month's key, and per day a keyed hash with the platform, version and two
 * languages) and the totals a Month Close leaves.
 *
 * No row holds an account, an address or a raw Install id. A month's key never leaves this module.
 */

/** The month's key, made on its first send. Insert-or-ignore, so two first sends agree on one key. */
const monthKey = (month) => {
  db.prepare('INSERT OR IGNORE INTO active_install_keys (month, secret) VALUES (?, ?)').run(month, crypto.randomBytes(32));

  return db.prepare('SELECT secret FROM active_install_keys WHERE month = ?').get(month).secret;
};

/** Each breakdown row, grouped by the value of its `column`. */
const groupRows = (rows, column) => {
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row[column])) groups.set(row[column], []);
    groups.get(row[column]).push({ platform: row.platform, version: row.version, count: row.count });
  }

  return groups;
};

/** Each live row with its month and its place among that hash's rows that month, oldest first. */
const rankedInMonth = (where) => `
  SELECT substr(day, 1, 7) AS month, platform, version, device_language, ai_language,
    ROW_NUMBER() OVER (PARTITION BY substr(day, 1, 7), hash ORDER BY day) AS nth
  FROM active_install_days ${where}
`;

/** Past every stored day and month, for a read with no end. */
const NO_END = '9999-12-31';

/** Closed periods of one kind from `since` to `to`, inclusive, grouped by period. */
const closedSince = (kind, since, to = NO_END) => groupRows(db.prepare(`
  SELECT period, platform, version, count FROM active_install_totals WHERE kind = ? AND period >= ? AND period <= ?
`).all(kind, since, to), 'period');

/** Each language column, under the name the admin route gives it. */
const LANGUAGE_COLUMNS = [['device', 'device_language'], ['ai', 'ai_language']];

/** A condition that `column` names no period of this kind with closed totals. */
const notClosed = (kind, column) => `${column} NOT IN (SELECT period FROM active_install_totals WHERE kind = '${kind}')`;

/** Rows of `{ period, language, count }` per dimension, grouped by period. Unsorted. */
const groupLanguages = (rowsOf) => {
  const groups = new Map();
  for (const [dimension, column] of LANGUAGE_COLUMNS) {
    for (const { period, language, count } of rowsOf(column, dimension)) {
      if (!groups.has(period)) groups.set(period, { device: [], ai: [] });
      groups.get(period)[dimension].push({ language, count });
    }
  }

  return groups;
};

/** Closed periods of one kind from `since` on, inclusive, by language. A period closed without them has none. */
const closedLanguagesSince = (kind, since) => groupLanguages((column, dimension) => db.prepare(`
  SELECT period, language, count FROM active_install_language_totals WHERE kind = ? AND dimension = ? AND period >= ?
`).all(kind, dimension, since));

const ActiveInstall = {
  /**
   * Count one Install on one day. A repeat that day changes nothing, so the first version and languages stay.
   *
   * @param {string} day - 'YYYY-MM-DD', UTC
   * @param {string} installId - A checked Install id
   * @param {string} platform - The build's platform
   * @param {string} version - The build's version, never version zero
   * @param {{ deviceLanguage: string, aiLanguage: string }} languages - Checked values, or `unknown`
   */
  record: db.transaction((day, installId, platform, version, { deviceLanguage, aiLanguage }) => {
    const hash = crypto.createHmac('sha256', monthKey(day.slice(0, 7))).update(installId).digest('hex');

    db.prepare(`
      INSERT OR IGNORE INTO active_install_days (day, hash, platform, version, device_language, ai_language)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(day, hash, platform, version, deviceLanguage, aiLanguage);
  }),

  /**
   * The earliest day with a counted install, live or closed.
   *
   * @returns {string|null} 'YYYY-MM-DD', UTC, or null with nothing counted
   */
  firstDay: () => db.prepare(`
    SELECT MIN(day) AS day FROM (
      SELECT MIN(day) AS day FROM active_install_days
      UNION ALL SELECT MIN(period) FROM active_install_totals WHERE kind = 'day'
    )
  `).get().day,

  /**
   * Each day's distinct installs since a day, inclusive, by platform and version. A closed day reads its totals.
   *
   * @param {string} since - 'YYYY-MM-DD', UTC
   * @param {string} [to] - 'YYYY-MM-DD', inclusive; no end by default
   * @returns {Map<string, Array<{ platform: string, version: string, count: number }>>} Day to breakdown
   */
  daysSince: (since, to = NO_END) => new Map([
    ...groupRows(db.prepare(`
      SELECT day, platform, version, COUNT(*) AS count FROM active_install_days
      WHERE day >= ? AND day <= ? GROUP BY day, platform, version
    `).all(since, to), 'day'),
    ...closedSince('day', since, to)
  ]),

  /**
   * Each month's distinct installs, each under the platform and version of its first row that month.
   * A closed month reads its totals.
   *
   * @returns {Map<string, Array<{ platform: string, version: string, count: number }>>} 'YYYY-MM' to breakdown
   */
  months: () => new Map([
    ...groupRows(db.prepare(`
      SELECT month, platform, version, COUNT(*) AS count FROM (${rankedInMonth('')})
      WHERE nth = 1 GROUP BY month, platform, version
    `).all(), 'month'),
    ...closedSince('month', '')
  ]),

  /**
   * Distinct installs in a day's month, up to that day. A closed month holds one total, so it is null when it
   * counted a day after this one.
   *
   * @param {string} day - 'YYYY-MM-DD', UTC
   * @returns {number|null} The count
   */
  monthThrough: (day) => {
    const month = day.slice(0, 7);
    const closed = db.prepare("SELECT SUM(count) AS count FROM active_install_totals WHERE kind = 'month' AND period = ?").get(month).count;
    if (closed === null) {
      return db.prepare('SELECT COUNT(DISTINCT hash) AS count FROM active_install_days WHERE day >= ? AND day <= ?')
        .get(`${month}-01`, day).count;
    }
    const later = db.prepare("SELECT 1 FROM active_install_totals WHERE kind = 'day' AND period > ? AND period <= ?")
      .get(day, `${month}-31`);

    return later ? null : closed;
  },

  /**
   * Each day's distinct installs since a day, inclusive, by Device Language and by AI Language.
   * A closed day reads its totals.
   *
   * @param {string} since - 'YYYY-MM-DD', UTC
   * @returns {Map<string, { device: Array<{ language: string, count: number }>, ai: Array<{ language: string, count: number }> }>}
   */
  languageDaysSince: (since) => new Map([
    ...groupLanguages((column) => db.prepare(`
      SELECT day AS period, ${column} AS language, COUNT(*) AS count FROM active_install_days
      WHERE day >= ? AND ${notClosed('day', 'day')}
      GROUP BY day, ${column}
    `).all(since)),
    ...closedLanguagesSince('day', since)
  ]),

  /**
   * Each month's distinct installs, each under the languages of its first row that month.
   * A closed month reads its totals.
   *
   * @returns {Map<string, { device: Array<{ language: string, count: number }>, ai: Array<{ language: string, count: number }> }>}
   */
  languageMonths: () => new Map([
    ...groupLanguages((column) => db.prepare(`
      SELECT month AS period, ${column} AS language, COUNT(*) AS count FROM (${rankedInMonth('')})
      WHERE nth = 1 AND ${notClosed('month', 'month')}
      GROUP BY month, ${column}
    `).all()),
    ...closedLanguagesSince('month', '')
  ]),

  /**
   * Month Close: write totals, by platform and version and by language, for every month before `current`, then delete its rows and every older key.
   * A month that already has totals keeps them, and only its rows go.
   *
   * @param {string} current - 'YYYY-MM', UTC; this month stays live
   * @returns {number} Months that gained totals
   */
  closeMonthsBefore: db.transaction((current) => {
    const months = db.prepare('SELECT DISTINCT substr(day, 1, 7) AS month FROM active_install_days WHERE day < ?')
      .all(`${current}-01`).map((row) => row.month);
    let closed = 0;

    for (const month of months) {
      if (!db.prepare("SELECT 1 FROM active_install_totals WHERE kind = 'month' AND period = ?").get(month)) {
        closed += 1;
        db.prepare(`
          INSERT INTO active_install_totals (kind, period, platform, version, count)
          SELECT 'day', day, platform, version, COUNT(*) FROM active_install_days
          WHERE substr(day, 1, 7) = ? GROUP BY day, platform, version
        `).run(month);
        db.prepare(`
          INSERT INTO active_install_totals (kind, period, platform, version, count)
          SELECT 'month', month, platform, version, COUNT(*) FROM (${rankedInMonth('WHERE substr(day, 1, 7) = ?')})
          WHERE nth = 1 GROUP BY platform, version
        `).run(month);
        for (const [dimension, column] of LANGUAGE_COLUMNS) {
          db.prepare(`
            INSERT INTO active_install_language_totals (kind, period, dimension, language, count)
            SELECT 'day', day, ?, ${column}, COUNT(*) FROM active_install_days
            WHERE substr(day, 1, 7) = ? GROUP BY day, ${column}
          `).run(dimension, month);
          db.prepare(`
            INSERT INTO active_install_language_totals (kind, period, dimension, language, count)
            SELECT 'month', month, ?, ${column}, COUNT(*) FROM (${rankedInMonth('WHERE substr(day, 1, 7) = ?')})
            WHERE nth = 1 GROUP BY ${column}
          `).run(dimension, month);
        }
      }
      db.prepare('DELETE FROM active_install_days WHERE substr(day, 1, 7) = ?').run(month);
    }

    db.prepare('DELETE FROM active_install_keys WHERE month < ?').run(current);

    return closed;
  })
};

module.exports = ActiveInstall;
