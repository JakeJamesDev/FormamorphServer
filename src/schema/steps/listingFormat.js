const { addColumns } = require('../columns');
const { formatOf, GATED_KINDS } = require('../../utils/contentFormat');
const { readWorldContentSync, readPendingContentSync } = require('../../utils/fileStorage');

/**
 * The format each listing's content needs, for the newer-content gate, and the same for held content.
 *
 * Fills every unfilled row of a gated kind from its content file. A row whose file cannot be read stays
 * unfilled and is tried again on the next boot. Avatars stay NULL: they have no format.
 */
const apply = (database) => {
  const added = addColumns(database, 'worlds', [['format', 'INTEGER']]).length > 0;
  let filled = 0;

  const kinds = JSON.stringify(GATED_KINDS);
  const rows = database.prepare(`
    SELECT id, kind, content_file FROM worlds
    WHERE format IS NULL AND kind IN (SELECT value FROM json_each(?))
  `).all(kinds);
  const setFormat = database.prepare('UPDATE worlds SET format = ? WHERE id = ?');
  for (const row of rows) {
    const content = row.content_file ? readWorldContentSync(row.content_file) : null;
    if (!content) continue;
    setFormat.run(formatOf(row.kind, content), row.id);
    filled++;
  }

  const held = database.prepare(`
    SELECT p.world_id, p.fields, p.content_file, w.kind FROM pending_updates p JOIN worlds w ON w.id = p.world_id
    WHERE p.content_file IS NOT NULL AND json_extract(p.fields, '$.format') IS NULL
      AND w.kind IN (SELECT value FROM json_each(?))
  `).all(kinds);
  const setFields = database.prepare('UPDATE pending_updates SET fields = ? WHERE world_id = ?');
  for (const update of held) {
    const content = readPendingContentSync(update.content_file);
    if (!content) continue;
    setFields.run(JSON.stringify({ ...JSON.parse(update.fields), format: formatOf(update.kind, content) }), update.world_id);
    filled++;
  }

  return added || filled > 0;
};

module.exports = { name: 'listingFormat', apply };
