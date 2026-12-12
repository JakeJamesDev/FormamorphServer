const { addColumns } = require('../columns');

/** What a deleted or edited source leaves on a thread and its saved answer, and when an answer left use. */
const apply = (database) => [
  addColumns(database, 'discord_threads', [['erased_id', 'TEXT'], ['edited_id', 'TEXT']]),
  addColumns(database, 'discord_saved_answers', [
    ['rewriting', 'INTEGER NOT NULL DEFAULT 0'], ['edited_id', 'TEXT'], ['left_use_at', 'TEXT'], ['asker_id', 'TEXT']
  ]),
  addColumns(database, 'discord_staff_posts', [['must_clear', 'INTEGER NOT NULL DEFAULT 0']])
].some((added) => added.length > 0);

module.exports = { name: 'discordErased', apply };
