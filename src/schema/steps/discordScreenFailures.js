const { addColumns } = require('../columns');

/** How many billed checks of each #help message gave no usable verdict. A row from before starts at 0, also a failed one. */
const apply = (database) => addColumns(database, 'discord_help_log', [
  ['screen_failures', 'INTEGER NOT NULL DEFAULT 0']
]).length > 0;

module.exports = { name: 'discordScreenFailures', apply };
