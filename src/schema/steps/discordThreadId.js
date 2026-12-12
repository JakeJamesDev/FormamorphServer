const { addColumns } = require('../columns');

/** The thread a #help channel message belongs to, when it is not the message the thread was started on. */
const apply = (database) => addColumns(database, 'discord_help_log', [['thread_id', 'TEXT']]).length > 0;

module.exports = { name: 'discordThreadId', apply };
