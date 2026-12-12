const { addColumns } = require('../columns');

/** Whether a thread had its one hand-off, and how many readable images each #help message has. */
const apply = (database) => [
  addColumns(database, 'discord_threads', [['handed_off', 'INTEGER NOT NULL DEFAULT 0']]),
  addColumns(database, 'discord_help_log', [['image_count', 'INTEGER']])
].some((added) => added.length > 0);

module.exports = { name: 'discordThreadCalls', apply };
