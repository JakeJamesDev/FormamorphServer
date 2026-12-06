const db = require('../config/db');
const TierChange = require('./TierChange');
const { utcDay } = require('../config/time');
const { TIER_KEYS } = require('../config/patreon');
const { netChanges } = require('../utils/tierChanges');
const { shiftDay, dayStart } = require('../utils/summaryPeriods');
const { PENDING_CANCEL, DECLINED, FORMER, FREE } = require('../utils/memberStatus');

/**
 * Supporter totals: one row per name per UTC day, kept forever.
 *
 * Names: `members:<tier>`, `linked:<tier>`, `status:pending_cancel:<tier>`, and `status:<declined|former|free>`
 * from the day's last member read; `closed` and `change:<kind>:<tier before>:<tier after>` from Day Close, with
 * `none` for no Tier.
 */

/** The Member statuses counted whole, without a Tier. */
const WHOLE_STATUSES = [DECLINED, FORMER, FREE];

const NONE = 'none';
const CLOSED = 'closed';

const upsert = (day, name, count) => db.prepare(`
  INSERT INTO supporter_totals (day, name, count) VALUES (?, ?, ?)
  ON CONFLICT (day, name) DO UPDATE SET count = excluded.count
`).run(day, name, count);

const changeName = (kind, tierBefore, tierAfter) => `change:${kind}:${tierBefore ?? NONE}:${tierAfter ?? NONE}`;

/** The parts of a stored name: `[group, ...rest]`, with `none` read back as no Tier. */
const partsOf = (name) => name.split(':').map((part) => (part === NONE ? null : part));

const SupporterTotal = {
  /**
   * Store the day's counts: members, linked accounts, and pending cancels per Tier, and the declined, former,
   * and free members. A later call on the same day replaces them. Nothing is stored while `tier_history` is off.
   *
   * @param {Array<{ tier: string|null, status: string }>} members - Each listed member's mapped Tier and status
   * @param {string} at - ISO time of the read
   */
  storeCounts: db.transaction((members, at) => {
    if (!TierChange.recordingSince()) return;

    const day = utcDay(new Date(at));
    const linked = new Map(db.prepare(`
      SELECT tier, COUNT(*) AS count FROM patreon_links WHERE tier IS NOT NULL GROUP BY tier
    `).all().map((row) => [row.tier, row.count]));

    const count = (match) => members.filter(match).length;
    for (const tier of TIER_KEYS) {
      upsert(day, `members:${tier}`, count((member) => member.tier === tier));
      upsert(day, `linked:${tier}`, linked.get(tier) || 0);
      upsert(day, `status:${PENDING_CANCEL}:${tier}`, count((member) => member.tier === tier && member.status === PENDING_CANCEL));
    }
    for (const status of WHOLE_STATUSES) upsert(day, `status:${status}`, count((member) => member.status === status));
  }),

  /**
   * Day Close: store the net Tier changes of each past UTC day, once, in order, from the first full day
   * after recording was turned on. A day whose start is past the Tier change retention is left open.
   *
   * @param {string|Date} [now] - The clock
   * @returns {number} Days closed
   */
  closeDays: db.transaction((now = new Date()) => {
    const since = TierChange.recordingSince();
    if (!since) return 0;

    const today = utcDay(new Date(now));
    const lastClosed = db.prepare('SELECT MAX(day) FROM supporter_totals WHERE name = ?').pluck().get(CLOSED);
    const afterOn = shiftDay(utcDay(new Date(since)), 1);
    const afterClosed = lastClosed ? shiftDay(lastClosed, 1) : afterOn;
    const cutoff = TierChange.cutoff(now);
    let closed = 0;

    for (let day = afterClosed > afterOn ? afterClosed : afterOn; day < today; day = shiftDay(day, 1)) {
      // Its rows may be deleted, so the day stays not recorded.
      if (dayStart(day) < cutoff) continue;

      const counts = new Map();
      for (const { kind, tierBefore, tierAfter } of netChanges(TierChange.between(dayStart(day), dayStart(shiftDay(day, 1))))) {
        const name = changeName(kind, tierBefore, tierAfter);
        counts.set(name, (counts.get(name) || 0) + 1);
      }
      for (const [name, count] of counts) upsert(day, name, count);
      upsert(day, CLOSED, 1);
      closed += 1;
    }

    return closed;
  }),

  /**
   * The supporter counts of the last day from `from` to `to` that has them, or null.
   *
   * @param {string} from - 'YYYY-MM-DD', inclusive
   * @param {string} to - 'YYYY-MM-DD', inclusive
   * @returns {{ day: string, members: Object<string, number>, linked: Object<string, number> }|null}
   */
  lastCountsBetween: (from, to) => {
    const day = db.prepare(`
      SELECT MAX(day) FROM supporter_totals WHERE day >= ? AND day <= ? AND name LIKE 'members:%'
    `).pluck().get(from, to);
    if (!day) return null;

    const { members, linked } = SupporterTotal.countsOn(day);
    return { day, members, linked };
  },

  /**
   * The counts of one day's last member read, or null when no read stored any. The status counts are null on a
   * day stored before they were counted.
   *
   * @param {string} day - 'YYYY-MM-DD'
   * @returns {{ members: Object<string, number>, linked: Object<string, number>,
   *   pendingCancel: Object<string, number>|null, declined: number|null, former: number|null, free: number|null }|null}
   */
  countsOn: (day) => {
    const stored = new Map(db.prepare(`
      SELECT name, count FROM supporter_totals
      WHERE day = ? AND (name LIKE 'members:%' OR name LIKE 'linked:%' OR name LIKE 'status:%')
    `).all(day).map((row) => [row.name, row.count]));
    if (!TIER_KEYS.some((tier) => stored.has(`members:${tier}`))) return null;

    const perTier = (prefix) => Object.fromEntries(TIER_KEYS.map((tier) => [tier, stored.get(`${prefix}:${tier}`) ?? 0]));
    // Every read since the status counts began stores `status:free`, so its row marks a counted day.
    const statusCounted = stored.has(`status:${FREE}`);
    const whole = (status) => (statusCounted ? stored.get(`status:${status}`) ?? 0 : null);

    return {
      members: perTier('members'),
      linked: perTier('linked'),
      pendingCancel: statusCounted ? perTier(`status:${PENDING_CANCEL}`) : null,
      declined: whole(DECLINED),
      former: whole(FORMER),
      free: whole(FREE)
    };
  },

  /**
   * The Day Close totals from `from` to `to`: how many days are closed, and their changes summed.
   *
   * @param {string} from - 'YYYY-MM-DD', inclusive
   * @param {string} to - 'YYYY-MM-DD', inclusive
   * @returns {{ closedDays: number, changes: Array<{ kind: string, tierBefore: string|null, tierAfter: string|null, count: number }> }}
   */
  closedBetween: (from, to) => ({
    closedDays: db.prepare('SELECT COUNT(*) FROM supporter_totals WHERE day >= ? AND day <= ? AND name = ?')
      .pluck().get(from, to, CLOSED),
    changes: db.prepare(`
      SELECT name, SUM(count) AS count FROM supporter_totals
      WHERE day >= ? AND day <= ? AND name LIKE 'change:%' GROUP BY name
    `).all(from, to).map(({ name, count }) => {
      const [, kind, tierBefore, tierAfter] = partsOf(name);
      return { kind, tierBefore, tierAfter, count };
    })
  })
};

module.exports = SupporterTotal;
