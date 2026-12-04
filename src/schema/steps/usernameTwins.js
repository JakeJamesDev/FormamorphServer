const { PLACEHOLDER_ID } = require('../../config/accountDeletion');

const INDEX = 'idx_users_username_key_unflagged';

/**
 * One unflagged account per folded name, held by the database. Partial: flagged twins keep their names.
 *
 * The run that builds the index first flags every unflagged twin but the oldest (`created_at`, then `id`),
 * so twin data never fails a boot. The placeholder is never flagged and keeps its name.
 */
const apply = (database) => {
  if (database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?").get(INDEX)) return false;

  const flagged = database.prepare(`
    UPDATE users SET username_rename_required = 1
    WHERE id IN (
      SELECT id FROM (
        SELECT id, row_number() OVER (
          PARTITION BY username_key ORDER BY id = @placeholder DESC, created_at, id
        ) AS place
        FROM users WHERE username_rename_required = 0
      ) WHERE place > 1
    )
  `).run({ placeholder: PLACEHOLDER_ID }).changes;

  database.exec(`CREATE UNIQUE INDEX ${INDEX} ON users(username_key) WHERE username_rename_required = 0`);
  console.log(`Schema: usernameTwins flagged ${flagged} accounts for rename`);

  return true;
};

module.exports = { name: 'usernameTwins', apply };
