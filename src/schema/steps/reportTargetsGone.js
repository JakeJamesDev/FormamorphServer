/** The table that holds each kind of Report target. */
const TARGET_TABLES = { listing: 'worlds', comment: 'comments', profile: 'users' };

/**
 * Flag each open Report whose target no longer exists. The time of the removal is unknown, so the flag
 * holds the time of this run. The target is found by its own id, because an old comment Report has no
 * recorded parent.
 */
const apply = (database) => {
  const now = new Date().toISOString();

  return Object.entries(TARGET_TABLES).map(([kind, table]) => database.prepare(`
    UPDATE reports SET target_gone_at = ?
    WHERE target_kind = ? AND status = 'open' AND target_gone_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM ${table} WHERE ${table}.id = reports.target_id)
  `).run(now, kind).changes).some((changes) => changes > 0);
};

module.exports = { name: 'reportTargetsGone', apply };
