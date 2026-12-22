const { addColumns } = require('../columns');
const { PLACEHOLDER_ID, PLACEHOLDER_USERNAME } = require('../../config/accountDeletion');
const { changePlainTexts, storeValues, noticesWithValues } = require('../../utils/resultsNotice');

/**
 * `event_placements.author_id`: the account of each Place's author, so a Podium follows the account and not
 * its name. The results Notices that store values get the same IDs.
 *
 * Every boot links an unlinked Place through its Listing, because an older release writes none after a
 * rollback. Only the boot that adds the column also matches the stored name: later, a new account could
 * have taken it.
 */
const apply = (database) => {
  const added = addColumns(database, 'event_placements', [
    ['author_id', 'TEXT REFERENCES users (id) ON DELETE SET NULL']
  ]).length > 0;

  const placesLinked = linkPlaces(database, added);
  // While the Places still hold the names that the Notices hold.
  const noticesLinked = linkNotices(database, { added, report: added || placesLinked.length > 0 });
  hideErased(database, placesLinked);

  return added || placesLinked.length > 0 || noticesLinked;
};

/** Store the account of every Place that has none. Returns the Places it linked, with their stored names. */
const linkPlaces = (database, added) => {
  const unlinked = database.prepare(`
    SELECT p.rowid AS id, p.event_id, p.world_name, p.author_name, COALESCE(author.id, namesake.id) AS author_id
    FROM event_placements p
    LEFT JOIN worlds w ON w.id = p.world_id
    LEFT JOIN users author ON author.id = w.author_id
    LEFT JOIN users namesake ON @added = 1 AND namesake.username = p.author_name
    WHERE p.author_id IS NULL
  `).all({ added: Number(added) });

  const link = database.prepare('UPDATE event_placements SET author_id = ? WHERE rowid = ?');
  const linked = unlinked.filter((place) => place.author_id);
  for (const place of linked) link.run(place.author_id, place.id);

  if (linked.length || (added && unlinked.length)) {
    const missed = unlinked.length - linked.length;
    console.log(`Schema: placementAuthors linked ${linked.length} Places to an account, and found none for ${missed}`);
  }
  return linked;
};

/**
 * Store the account of every entry that has none in a results Notice with values. `report` logs the entries that
 * have none also when it links nothing. Returns whether it linked one.
 */
const linkNotices = (database, { added, report }) => {
  const accountExists = database.prepare('SELECT 1 FROM users WHERE id = ?');
  const namesake = database.prepare('SELECT id FROM users WHERE username = ?').pluck();
  const samePlace = database.prepare(`
    SELECT p.author_id FROM events e JOIN event_placements p ON p.event_id = e.id
    WHERE e.results_message_id = ? AND p.world_name = ? AND p.author_name = ? AND p.author_id IS NOT NULL
  `).pluck();

  const accountOf = (notice, entry) => {
    // Only an Erasure by an older release leaves the ID of an account that is gone.
    if (entry.author_id) return accountExists.get(entry.author_id) ? entry.author_id : PLACEHOLDER_ID;
    return samePlace.get(notice.id, entry.world_name, entry.author_name)
      ?? (added ? namesake.get(entry.author_name) : undefined);
  };

  let linked = 0;
  let missed = 0;
  const incomplete = [];

  for (const notice of noticesWithValues(database)) {
    let [found, lost] = [0, 0];
    const placements = notice.params.placements.map((entry) => {
      const account = accountOf(notice, entry);
      if (!account) lost += 1;
      if (!account || account === entry.author_id) return entry;

      found += 1;
      return { ...entry, author_id: account, ...(account === PLACEHOLDER_ID && { author_name: PLACEHOLDER_USERNAME }) };
    });

    if (found) storeValues(database, notice.id, { ...notice.params, placements });
    if (lost) incomplete.push(notice.id);
    linked += found;
    missed += lost;
  }

  if (linked || (report && missed)) {
    const where = missed ? ` in ${incomplete.join(', ')}` : '';
    console.log(`Schema: placementAuthors linked ${linked} Notice entries to an account, and found none for ${missed}${where}`);
  }
  return linked > 0;
};

/**
 * Remove the old name from each Place that this boot gave to the Placeholder, and from the plain-text Notice. An
 * older release leaves it there when it renames a winner and then erases the account.
 */
const hideErased = (database, linked) => {
  const erased = linked.filter((place) => place.author_id === PLACEHOLDER_ID);

  changePlainTexts(database, erased, { name: PLACEHOLDER_USERNAME });

  const hide = database.prepare('UPDATE event_placements SET author_name = ? WHERE rowid = ?');
  for (const place of erased) hide.run(PLACEHOLDER_USERNAME, place.id);
};

module.exports = { name: 'placementAuthors', apply };
