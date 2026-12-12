const { addColumns } = require('../columns');

/** The newest post when the user decided on a saved answer, and whether their ❌ reopened its thread. */
const apply = (database) => addColumns(database, 'discord_saved_answers', [
  ['decided_post_id', 'TEXT'], ['reopened_thread', 'INTEGER NOT NULL DEFAULT 0']
]).length > 0;

module.exports = { name: 'discordStaff', apply };
