const db = require('../config/db');
const { keepErased } = require('../discordBot/text');

/** A stored transcription column as `{ images, notRead }`, or null. */
const parseTranscription = (value) => (value ? JSON.parse(value) : null);

/** Rows with their transcription column parsed. */
const withParsed = (rows) => rows.map((row) => ({ ...row, transcription: parseTranscription(row.transcription) }));

/**
 * The Discord help bot's #help log. `schema/tables` says what a row holds.
 */
const DiscordHelpLog = {
  /**
   * Log one message. A message logged before keeps its row.
   *
   * @param {Object} row
   * @param {string} row.messageId
   * @param {string} row.channelId - The channel, or the thread it was posted in
   * @param {string} row.authorId
   * @param {string} row.content
   * @param {string|null} row.replyTo - The message it is a Discord reply to
   * @param {string} row.createdAt - ISO instant
   * @param {number} [row.imageCount] - How many readable images it has
   */
  record: ({ messageId, channelId, authorId, content, replyTo, createdAt, imageCount = 0 }) => {
    db.prepare(`
      INSERT OR IGNORE INTO discord_help_log (message_id, channel_id, author_id, content, reply_to, created_at, image_count)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(messageId, channelId, authorId, content, replyTo ?? null, createdAt, imageCount);
  },

  /**
   * Put a channel message in a thread's conversation.
   *
   * @param {string} messageId
   * @param {string} threadId
   */
  setThread: (messageId, threadId) => {
    db.prepare('UPDATE discord_help_log SET thread_id = ? WHERE message_id = ?').run(threadId, messageId);
  },

  /**
   * Take an edit. A message the bot already replied to keeps its text (HB-Q38), unless it belongs to a thread. New
   * text, or readings dropped, drops the check's verdict.
   *
   * @param {string} messageId
   * @param {string} newText
   * @param {number} imageCount - How many readable images it has now
   * @param {Function} reconcile - `(transcription)` → the transcription the edit leaves
   * @returns {boolean} Whether the log took a change of the text or the images
   */
  edit: (messageId, newText, imageCount, reconcile) => {
    const row = db.prepare(`
      SELECT content, screen, transcription, image_count FROM discord_help_log log
      WHERE message_id = @messageId AND (
        thread_id IS NOT NULL
        OR NOT EXISTS (SELECT 1 FROM discord_replies WHERE player_message_id = @messageId)
        OR EXISTS (SELECT 1 FROM discord_threads t WHERE t.thread_id IN (log.channel_id, @messageId)
          OR t.thread_id IN (SELECT message_id FROM discord_replies WHERE player_message_id = @messageId))
      )
    `).get({ messageId });
    if (!row) return false;
    const content = keepErased(row.content, newText);
    const before = parseTranscription(row.transcription);
    const after = reconcile(before);
    const readingsChanged = JSON.stringify(before?.images ?? []) !== JSON.stringify(after?.images ?? []);
    db.prepare('UPDATE discord_help_log SET content = ?, image_count = ?, transcription = ?, screen = ? WHERE message_id = ?').run(
      content, imageCount, after ? JSON.stringify(after) : null, row.content === content && !readingsChanged ? row.screen : null, messageId
    );

    return row.content !== content || readingsChanged || (row.image_count !== null && row.image_count !== imageCount);
  },

  /**
   * Store the check's verdict on a message, unless an edit changed the text it read or removed images whose
   * readings it read.
   *
   * @param {string} messageId
   * @param {string} content - The text the check read
   * @param {'clean'|'explicit'|'failed'} screen
   * @param {{ images: string[] }|null} [seen] - The transcription the check read, as stored
   */
  setScreen: (messageId, content, screen, seen = null) => {
    if (!(seen?.images?.length > 0)) {
      db.prepare('UPDATE discord_help_log SET screen = ? WHERE message_id = ? AND content = ?').run(screen, messageId, content);
      return;
    }
    db.prepare('UPDATE discord_help_log SET screen = ? WHERE message_id = ? AND content = ? AND transcription = ?')
      .run(screen, messageId, content, JSON.stringify(seen));
  },

  /**
   * Store the image read's transcription, whatever the text is now. A deleted message stays deleted, and
   * images an edit removed during the read stay removed.
   *
   * @param {string} messageId
   * @param {{ images: string[], notRead: number }} transcription
   */
  setTranscription: (messageId, transcription) => {
    db.prepare('UPDATE discord_help_log SET transcription = ? WHERE message_id = ? AND transcription IS NULL')
      .run(JSON.stringify(transcription), messageId);
  },

  /**
   * Store the transcription of a read that came after the message's check (Q10, Q11), unless the row holds one. A
   * clean mark goes, so the next check covers the reading.
   *
   * @param {string} messageId
   * @param {{ images: string[], notRead: number }} transcription
   */
  setPairTranscription: (messageId, transcription) => {
    db.prepare(`
      UPDATE discord_help_log SET transcription = ?, screen = CASE WHEN screen = 'clean' THEN NULL ELSE screen END
      WHERE message_id = ? AND transcription IS NULL
    `).run(JSON.stringify(transcription), messageId);
  },

  /**
   * Mark or clear an image read of a logged message that the hourly recheck owes.
   *
   * @param {string} messageId
   * @param {boolean} owed
   */
  setImageReadOwed: (messageId, owed) => {
    db.prepare('UPDATE discord_help_log SET image_read_owed = ? WHERE message_id = ?').run(owed ? 1 : null, messageId);
  },

  /**
   * Messages whose image read is owed, oldest first.
   *
   * @returns {string[]} Message ids
   */
  owedImageReads: () => db.prepare(`
    SELECT message_id FROM discord_help_log WHERE image_read_owed = 1 ORDER BY created_at
  `).all().map((row) => row.message_id),

  /**
   * Mark a message explicit from its images, whatever the text is now (Q6), unless an edit removed them.
   *
   * @param {string} messageId
   * @returns {boolean} Whether the mark landed
   */
  markExplicit: (messageId) => db.prepare(
    "UPDATE discord_help_log SET screen = 'explicit' WHERE message_id = ? AND transcription IS NULL"
  ).run(messageId).changes > 0,

  /**
   * @param {string} messageId
   * @returns {{ messageId: string, channelId: string, authorId: string, content: string, replyTo: string|null,
   *   createdAt: string, screen: string|null, transcription: { images: string[], notRead: number }|null,
   *   imageCount: number|null }|undefined}
   */
  get: (messageId) => {
    const row = db.prepare(`
      SELECT message_id AS messageId, channel_id AS channelId, author_id AS authorId, content, reply_to AS replyTo,
        created_at AS createdAt, screen, transcription, image_count AS imageCount
      FROM discord_help_log WHERE message_id = ?
    `).get(messageId);

    return row && { ...row, transcription: parseTranscription(row.transcription) };
  },

  /** Whether a person has a logged message from `at` (ISO) or before. */
  hasPostUntil: (authorId, at) => db.prepare('SELECT 1 FROM discord_help_log WHERE author_id = ? AND created_at <= ? LIMIT 1')
    .get(authorId, at) !== undefined,

  /**
   * Where each channel or thread with logged messages stands, by Discord id: at its newest one that the bot did not
   * write. An answer can come after a message the bot missed, so a thread with only posts of the bot stands nowhere yet.
   * #help then stands at the oldest of them, because its history has no start to read from.
   *
   * @param {string} helpId - The id of #help
   * @returns {{ channelId: string, momentId: string|null }[]}
   */
  moments: (helpId) => db.prepare(`
    SELECT channel_id AS channelId,
      CAST(COALESCE(MAX(CASE WHEN is_bot THEN NULL ELSE id END), CASE WHEN channel_id = ? THEN MIN(id) END) AS TEXT) AS momentId
    FROM (
      SELECT channel_id, CAST(message_id AS INTEGER) AS id, message_id IN (SELECT message_id FROM discord_replies) AS is_bot
      FROM discord_help_log
    ) GROUP BY channel_id
  `).all(helpId),

  /**
   * Every logged message of one channel or thread, oldest first by Discord id.
   *
   * @param {string} channelId
   * @returns {string[]} Message ids
   */
  idsIn: (channelId) => db.prepare('SELECT message_id FROM discord_help_log WHERE channel_id = ? ORDER BY CAST(message_id AS INTEGER)')
    .all(channelId).map((row) => row.message_id),

  /**
   * The oldest logged message in a channel or thread.
   *
   * @param {string} channelId
   * @returns {string|null} The message id
   */
  oldestIn: (channelId) => db.prepare(`
    SELECT message_id FROM discord_help_log WHERE channel_id = ? ORDER BY created_at, CAST(message_id AS INTEGER) LIMIT 1
  `).get(channelId)?.message_id ?? null,

  /**
   * Every row that belongs to one player's side of a channel, oldest first: their messages, the bot's posts to
   * them, and the user's messages that reply to either or mention them. `role` is `player`, `bot` or `user`.
   * A bot post whose log row is gone keeps its time and has null content. `toUser` is 1 on a player message
   * that replies to the user. `screen` is the check's verdict on a player message. `transcription` is the
   * message's image read, or null, and `imageCount` how many images it has.
   *
   * A thread's side holds the message the thread was started on, the question when that message is the bot's
   * answer, and the channel messages that belong to it. A channel's side leaves the last out, and a message a
   * thread was started on, unless the bot answered them in the channel. A mention counts in a user's message that
   * belongs to no thread.
   *
   * @param {Object} query
   * @param {string} query.channelId - The channel, or the thread
   * @param {string} query.playerId
   * @param {string|null} query.userId - The user's account id from the setting
   * @param {string} query.before - ISO instant, exclusive
   * @returns {{ messageId: string, role: string, content: string|null, replyTo: string|null, toUser: number,
   *   createdAt: string, screen: string|null, transcription: { images: string[], notRead: number }|null,
   *   imageCount: number|null }[]}
   */
  playerSide: ({ channelId, playerId, userId, before }) => withParsed(db.prepare(`
    WITH bot AS (
      SELECT message_id, created_at FROM discord_replies
      WHERE player_id = @playerId AND (channel_id = @channelId OR message_id = @channelId)
    ), player AS (
      SELECT message_id, content, reply_to, created_at, screen, transcription, image_count FROM discord_help_log log
      WHERE author_id = @playerId AND (
        message_id IN (@channelId, (SELECT player_message_id FROM discord_replies WHERE message_id = @channelId))
        OR thread_id = @channelId OR (channel_id = @channelId AND (
          (thread_id IS NULL AND NOT EXISTS (SELECT 1 FROM discord_threads WHERE discord_threads.thread_id = log.message_id))
          OR EXISTS (SELECT 1 FROM discord_replies WHERE player_message_id = log.message_id AND channel_id = @channelId)
        ))
      )
    ), user_side AS (
      SELECT message_id, content, reply_to, created_at, transcription, image_count, thread_id FROM discord_help_log
      WHERE channel_id = @channelId AND author_id = @userId
    )
    SELECT * FROM (
      SELECT message_id AS messageId, 'player' AS role, content, reply_to AS replyTo,
        reply_to IN (SELECT message_id FROM user_side) AS toUser, created_at AS createdAt, screen, transcription,
        image_count AS imageCount
      FROM player
      UNION ALL
      SELECT bot.message_id, 'bot', log.content, NULL, 0, bot.created_at, NULL, NULL, NULL FROM bot LEFT JOIN discord_help_log log USING (message_id)
      UNION ALL
      SELECT message_id, 'user', content, reply_to, 0, created_at, NULL, transcription, image_count FROM user_side
      WHERE reply_to IN (SELECT message_id FROM player) OR reply_to IN (SELECT message_id FROM bot)
        OR (thread_id IS NULL AND (instr(content, '<@' || @playerId || '>') > 0 OR instr(content, '<@!' || @playerId || '>') > 0))
    ) WHERE createdAt < @before ORDER BY createdAt
  `).all({ channelId, playerId, userId, before })),

  /**
   * Every logged message of a thread, oldest first: the posts in it, the message it was started on, the question
   * when that message is the bot's answer, the channel messages that belong to it, the bot's inline answers to those,
   * and the user's channel replies to any but the inline answers, also from before the thread existed.
   *
   * @param {string} threadId - A thread, or a channel message that may get one
   * @param {string|null} userId - The user's account id from the setting
   * @returns {{ messageId: string, authorId: string, isBot: boolean, content: string, createdAt: string,
   *   screen: string|null, transcription: { images: string[], notRead: number }|null, imageCount: number|null }[]}
   */
  threadSide: (threadId, userId) => withParsed(db.prepare(`
    WITH started AS (
      SELECT @threadId AS message_id
      UNION SELECT player_message_id FROM discord_replies WHERE message_id = @threadId
      UNION SELECT message_id FROM discord_help_log WHERE thread_id = @threadId
    )
    SELECT message_id AS messageId, author_id AS authorId, content, created_at AS createdAt, screen, transcription,
      image_count AS imageCount, message_id IN (SELECT message_id FROM discord_replies) AS isBot
    FROM discord_help_log
    WHERE channel_id = @threadId OR message_id IN (SELECT message_id FROM started)
      OR message_id IN (SELECT message_id FROM discord_replies WHERE player_message_id IN (SELECT message_id FROM started))
      OR (author_id = @userId AND reply_to IN (SELECT message_id FROM started))
    ORDER BY created_at, CAST(message_id AS INTEGER)
  `).all({ threadId, userId })).map((row) => ({ ...row, isBot: row.isBot === 1 })),

  /**
   * The newest messages members and the user posted in a channel before an instant, oldest first, whatever thread
   * they belong to. `replied` is 1 when the bot posted for the message, and `title` names the thread it answered in.
   *
   * @param {string} channelId
   * @param {string} before - ISO instant, exclusive
   * @param {number} [limit]
   * @returns {{ messageId: string, authorId: string, content: string, createdAt: string, screen: string|null,
   *   replied: number, title: string|null }[]}
   */
  channelBefore: (channelId, before, limit = 50) => db.prepare(`
    SELECT message_id AS messageId, author_id AS authorId, content, created_at AS createdAt, screen,
      EXISTS (SELECT 1 FROM discord_replies r WHERE r.player_message_id = log.message_id) AS replied,
      (SELECT title FROM discord_threads t WHERE t.thread_id = log.message_id) AS title
    FROM discord_help_log log
    WHERE channel_id = @channelId AND created_at < @before
      AND message_id NOT IN (SELECT message_id FROM discord_replies)
    ORDER BY created_at DESC, CAST(message_id AS INTEGER) DESC LIMIT @limit
  `).all({ channelId, before, limit }).reverse(),

  /**
   * What a player's note may read, across #help and its threads, oldest first: their messages except those the
   * check found explicit, the bot's posts to them, and the user's messages that reply to either or mention them.
   * `screen` is the check's verdict on a player message.
   *
   * @param {Object} query
   * @param {string} query.playerId
   * @param {string|null} query.userId - The user's account id from the setting
   * @param {string} query.after - ISO instant, exclusive
   * @param {string} query.until - ISO instant, inclusive
   * @param {number} [query.limit] - The newest rows to keep
   * @returns {{ messageId: string, role: 'player'|'bot'|'user', content: string, createdAt: string, screen: string|null,
   *   transcription: { images: string[], notRead: number }|null }[]}
   */
  noteSource: ({ playerId, userId, after, until, limit = 40 }) => withParsed(db.prepare(`
    WITH bot AS (
      SELECT message_id, created_at FROM discord_replies WHERE player_id = @playerId
    ), player AS (
      SELECT message_id, content, created_at, transcription, screen FROM discord_help_log
      WHERE author_id = @playerId AND screen IS NOT 'explicit'
    )
    SELECT * FROM (
      SELECT message_id AS messageId, 'player' AS role, content, created_at AS createdAt, transcription, screen FROM player
      UNION ALL
      SELECT message_id, 'bot', log.content, bot.created_at, NULL, NULL FROM bot JOIN discord_help_log log USING (message_id)
      UNION ALL
      SELECT message_id, 'user', content, created_at, transcription, NULL FROM discord_help_log
      WHERE author_id = @userId AND (reply_to IN (SELECT message_id FROM player) OR reply_to IN (SELECT message_id FROM bot)
        OR instr(content, '<@' || @playerId || '>') > 0 OR instr(content, '<@!' || @playerId || '>') > 0)
    ) WHERE createdAt > @after AND createdAt <= @until ORDER BY createdAt DESC LIMIT @limit
  `).all({ playerId, userId, after, until, limit }).reverse())
};

module.exports = DiscordHelpLog;
