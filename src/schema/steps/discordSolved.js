const { addColumns } = require('../columns');

/** Whether a thread is solved, where its ✅ stands, which post has its Mark solved button, and which posts are rated. */
const apply = (database) => [
  addColumns(database, 'discord_threads', [
    ['solved', 'INTEGER NOT NULL DEFAULT 0'], ['mark_channel_id', 'TEXT'], ['mark_id', 'TEXT'], ['button_post_id', 'TEXT']
  ]),
  addColumns(database, 'discord_replies', [['rated', 'INTEGER NOT NULL DEFAULT 0']])
].some((added) => added.length > 0);

module.exports = { name: 'discordSolved', apply };
