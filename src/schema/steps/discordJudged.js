const { addColumns } = require('../columns');

/** How far each thread was judged and summarized, what it still waits for, and whether the user rejected it. */
const apply = (database) => addColumns(database, 'discord_threads', [
  ['judged_id', 'TEXT'], ['judged_at', 'TEXT'], ['written_id', 'TEXT'], ['summary_owed', 'INTEGER NOT NULL DEFAULT 0'],
  ['summary_at', 'TEXT'], ['summary_tried_at', 'TEXT'], ['summary_tries', 'INTEGER NOT NULL DEFAULT 0'],
  ['screen_tries', 'INTEGER NOT NULL DEFAULT 0'], ['rejected_id', 'TEXT']
]).length > 0;

module.exports = { name: 'discordJudged', apply };
