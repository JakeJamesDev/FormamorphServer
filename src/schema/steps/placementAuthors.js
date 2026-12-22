const { addColumns } = require('../columns');
const { PLACEHOLDER_ID, PLACEHOLDER_USERNAME } = require('../../config/accountDeletion');

/**
 * `event_placements.author_id`: the account of each Place's author, so a Podium follows the account and not
 * its name.
 *
 * Every boot links an unlinked Place through its Listing, because an older release writes none after a
 * rollback. Only the boot that adds the column also matches the stored name: later, a new account could
 * have taken it.
 */
const apply = (database) => {
  const added = addColumns(database, 'event_placements', [
    ['author_id', 'TEXT REFERENCES users (id) ON DELETE SET NULL']
  ]).length > 0;

  const unlinked = database.prepare(`
    SELECT p.rowid AS id, p.author_name AS name, COALESCE(author.id, namesake.id) AS account
    FROM event_placements p
    LEFT JOIN worlds w ON w.id = p.world_id
    LEFT JOIN users author ON author.id = w.author_id
    LEFT JOIN users namesake ON @added = 1 AND namesake.username = p.author_name
    WHERE p.author_id IS NULL
  `).all({ added: Number(added) });

  const link = database.prepare('UPDATE event_placements SET author_id = ?, author_name = ? WHERE rowid = ?');
  const linked = unlinked.filter(({ account }) => account);
  for (const { id, name, account } of linked) {
    // The Placeholder's ID never stands beside a name that an Erasure should have removed.
    link.run(account, account === PLACEHOLDER_ID ? PLACEHOLDER_USERNAME : name, id);
  }

  if (linked.length || (added && unlinked.length)) {
    const missed = unlinked.length - linked.length;
    console.log(`Schema: placementAuthors linked ${linked.length} Places to an account, and found none for ${missed}`);
  }

  return added || linked.length > 0;
};

module.exports = { name: 'placementAuthors', apply };
