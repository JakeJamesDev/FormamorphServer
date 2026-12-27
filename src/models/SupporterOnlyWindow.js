const db = require('../config/db');
const World = require('./World');
const { isSupporterOnlyNow, hasPassedEndDate } = require('../utils/supporterWindow');
const { scheduleOrderRefusal, scheduleSnippet } = require('../utils/supporterSchedule');
const { listingCacheFiles } = require('../utils/supporterProcessing');
const { moveWorldContent, deleteSupporterFileOrThrow } = require('../utils/fileStorage');

/**
 * Supporter-only window module: opens, changes and ends every window. It alone writes the flag, the end
 * date, the expiry date and the schedule rows.
 *
 * Each action is one transaction with no `await` in it, so nothing comes between its read and its write. The
 * content file moves last: a failed move rolls the rows back. The caller writes the returned audit entries
 * after the commit, in order, under its own actor. An entry that carries an actor keeps it.
 */

const ENTRY_REFUSAL = 'A contest entry cannot be Supporter-only';

// The date ended the window, so nobody did.
const BY_DATE = { actor: null, targetUser: null };

const entryFor = (world, action, extra = {}) => ({
  action, targetKind: world.kind || 'world', targetName: world.name, targetId: world.id, ...extra
});
const untilEntry = (world, until) => entryFor(world, 'listing_supporter_until', { snippet: until || 'none' });
const scheduleEntry = (world, rows, until) =>
  entryFor(world, 'listing_supporter_schedule', { snippet: scheduleSnippet(rows, until) });

const replaceSchedule = (id, rows) => {
  db.prepare('DELETE FROM supporter_schedule WHERE world_id = ?').run(id);
  const insert = db.prepare('INSERT INTO supporter_schedule (world_id, tier, opens_at) VALUES (?, ?, ?)');
  for (const { tier, opens_at: opensAt } of rows) insert.run(id, tier, opensAt);
};

// Whether two schedules hold the same rows, whatever their order.
const rowsKey = (rows) => JSON.stringify([...rows].sort((a, b) => a.tier.localeCompare(b.tier)));

/** Clear the window's columns and its pin, and give the entries. The caller moves the content. */
const close = (world, now) => {
  const byDate = hasPassedEndDate(world, now);
  // Staff who pin a listing after its end date pin it as an open one.
  const pinnedLate = byDate && Date.parse(world.pinned_at) > Date.parse(world.supporter_until);
  const unpins = Boolean(world.pinned_at) && !pinnedLate;

  db.prepare('UPDATE worlds SET supporter_only = 0, supporter_until = NULL, supporter_expired_at = ? WHERE id = ?')
    .run(new Date(now).toISOString(), world.id);
  if (unpins) World.unpin(world.id);

  const by = byDate ? BY_DATE : {};
  return [
    entryFor(world, byDate ? 'listing_supporter_expired' : 'listing_supporter_only_cleared', by),
    ...(unpins ? [entryFor(world, 'listing_unpinned', by)] : [])
  ];
};

const open = (world, { until, scheduleRows = [] }, now) => {
  if (world.contest_event_id) return { refusal: ENTRY_REFUSAL };

  // The sweep has not reached the old window yet. Its content is still private, so the move below finds nothing.
  const ended = world.supporter_only ? close(world, now) : [];
  const endDate = until || null;
  db.prepare('UPDATE worlds SET supporter_only = 1, supporter_until = ?, supporter_expired_at = NULL WHERE id = ?')
    .run(endDate, world.id);
  replaceSchedule(world.id, scheduleRows);

  const row = World.findById(world.id);
  moveWorldContent(world.content_file, true);
  return {
    row,
    entries: [
      ...ended,
      entryFor(world, 'listing_supporter_only'),
      ...(endDate ? [untilEntry(world, endDate)] : []),
      ...(scheduleRows.length > 0 ? [scheduleEntry(world, scheduleRows, endDate)] : [])
    ]
  };
};

const change = (world, { until, scheduleRows }) => {
  const before = World.scheduleRows(world.id);
  const rows = scheduleRows || before;
  const endDate = (until === undefined ? world.supporter_until : until) || null;

  // A new end date alone can strand a stage that opens after it.
  const stranded = !scheduleRows && until !== undefined ? scheduleOrderRefusal(rows, endDate) : null;
  if (stranded) return { refusal: stranded };

  const endChanged = endDate !== (world.supporter_until || null);
  const rowsChanged = rowsKey(rows) !== rowsKey(before);
  if (endChanged) db.prepare('UPDATE worlds SET supporter_until = ? WHERE id = ?').run(endDate, world.id);
  if (rowsChanged) replaceSchedule(world.id, rows);

  return {
    row: World.findById(world.id),
    entries: [
      ...(endChanged ? [untilEntry(world, endDate)] : []),
      ...(rowsChanged ? [scheduleEntry(world, rows, endDate)] : [])
    ]
  };
};

/**
 * Open a listing's window, or change the one that runs. Runs in its own transaction, or as part of the
 * caller's.
 *
 * @param {string} id - World ID
 * @param {Object} request - `{ until, scheduleRows }`, checked by the caller. In a window that runs, an
 *   undefined part stays as it is; `null` clears the end date and `[]` the schedule
 * @returns {Object} `{ row, entries }`, or `{ refusal }` with a text and nothing changed
 * @throws {Error} When the listing is gone
 */
const turnOn = db.transaction((id, request) => {
  const now = Date.now();
  const world = World.findById(id);
  if (!world) throw new Error(`Listing ${id} is gone`);

  return isSupporterOnlyNow(world, now) ? change(world, request) : open(world, request, now);
  // Immediate, because it reads before it writes: it waits for the Discord bot's write lock instead of failing.
}).immediate;

/**
 * End a listing's window and open the listing to everyone. The caller then runs `clearCachedCopies`.
 *
 * @param {string} id - World ID
 * @param {Object} [options]
 * @param {boolean} [options.byStaff] - Staff end it now. Without it, only a window whose end date has passed ends
 * @param {number} [options.now] - Epoch milliseconds
 * @returns {{ row: Object, entries: Object[] }|null} Null when there was no such window to end
 */
const end = db.transaction((id, { byStaff = false, now = Date.now() } = {}) => {
  const world = World.findById(id);
  if (!world || !world.supporter_only) return null;
  if (!byStaff && !hasPassedEndDate(world, now)) return null;

  const entries = close(world, now);
  const row = World.findById(id);
  moveWorldContent(world.content_file, false);
  return { row, entries };
}).immediate;

/**
 * Delete the per-account copies of a listing whose window ended. Never throws: the window is over, so a copy
 * that stays is logged and the next one is tried.
 *
 * @param {string} id - World ID
 */
const clearCachedCopies = async (id) => {
  let copies = [];
  try {
    copies = await listingCacheFiles(id);
  } catch (error) {
    console.error(`Ended the Supporter-only window of ${id} but could not list its cached copies:`, error);
  }

  for (const fileName of copies) {
    try {
      await deleteSupporterFileOrThrow(fileName);
    } catch (error) {
      console.error(`Ended the Supporter-only window of ${id} but could not delete ${fileName}:`, error);
    }
  }
};

module.exports = { turnOn, end, clearCachedCopies };
