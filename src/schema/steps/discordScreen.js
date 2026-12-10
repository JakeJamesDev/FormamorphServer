const { addColumns } = require('../columns');

/**
 * The check's verdict on each #help message, kept on the row that holds the text (Q45, Q46). Rows from
 * before the column take it from the reply their check led to.
 */
const apply = (database) => {
  if (addColumns(database, 'discord_help_log', [
    ['screen', "TEXT CHECK (screen IN ('clean', 'explicit', 'failed'))"]
  ]).length === 0) return false;

  database.exec(`
    UPDATE discord_help_log SET screen = CASE (
      SELECT kind FROM discord_limit_counts c
      WHERE c.message_id = discord_help_log.message_id AND c.kind IN ('answer', 'handoff', 'decline')
      ORDER BY c.id DESC LIMIT 1
    ) WHEN 'decline' THEN 'explicit' WHEN 'answer' THEN 'clean' WHEN 'handoff' THEN 'clean' END
  `);

  return true;
};

module.exports = { name: 'discordScreen', apply };
