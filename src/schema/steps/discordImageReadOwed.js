const { addColumns } = require('../columns');

/** Marks a #help message whose pair-time image read was gated or failed, so the hourly recheck reads it once. */
const apply = (database) => addColumns(database, 'discord_help_log', [['image_read_owed', 'INTEGER']]).length > 0;

module.exports = { name: 'discordImageReadOwed', apply };
