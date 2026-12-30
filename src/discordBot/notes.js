const DiscordBotData = require('../models/DiscordBotData');
const DiscordHelpLog = require('../models/DiscordHelpLog');
const DiscordIgnoredPlayer = require('../models/DiscordIgnoredPlayer');
const DiscordNote = require('../models/DiscordNote');
const { CONVERSATION_GAP_MS } = require('./conversations');
const { isEmptyRow } = require('./images');
const { takesPlace } = require('./postScreening');
const { NOTE_MAX_CHARS, NOTE_SCHEMA, NOTE_SYSTEM, noteContent } = require('./persona');

const NOTE_MAX_TOKENS = 400;
/** The most posts one note reads, the newest ones. */
const NOTE_SOURCE_POSTS = 40;

/** A timer that never holds the process open. */
const unrefTimeout = (fn, ms) => {
  const timer = setTimeout(fn, ms);
  timer.unref?.();
  return timer;
};

/**
 * The player note (Q4): written by the check model once a player's conversation has been quiet for
 * `CONVERSATION_GAP_MS`. One timer per player, rebuilt from stored rows at start.
 *
 * @param {Object} deps
 * @param {Function} deps.settings - Returns the current `discord_bot` value
 * @param {ReturnType<import('./meter').createMeter>} deps.meter - Makes each model call
 * @param {ReturnType<import('./postScreening').createPostScreening>} deps.screening - Says what a note may read
 * @param {Function} deps.now - Returns the current Date
 * @param {Function} deps.log
 * @param {Function} [deps.schedule] - `(fn, ms)` → a handle
 * @param {Function} [deps.cancel] - Clears a handle
 */
const createNoteKeeper = ({ settings, meter, screening, now, log, schedule = unrefTimeout, cancel = clearTimeout }) => {
  const timers = new Map();

  const clear = (playerId) => {
    if (timers.has(playerId)) cancel(timers.get(playerId));
    timers.delete(playerId);
  };

  const plan = (playerId, lastAt) => {
    clear(playerId);
    // The bot answers the calls of the user and of ignored players, and keeps no note about them.
    if (playerId === settings().userId || DiscordIgnoredPlayer.has(playerId)) return;
    const delay = Math.max(0, Date.parse(lastAt) + CONVERSATION_GAP_MS - now().getTime());
    timers.set(playerId, schedule(() => {
      timers.delete(playerId);
      void write(playerId).catch((error) => log(`Discord bot: a note failed (${error.message}).`));
    }, delay));
  };

  const write = async (playerId) => {
    const config = settings();
    const lastAt = DiscordNote.lastActivity(playerId, config.userId);
    if (!lastAt) return;
    if (now().getTime() - Date.parse(lastAt) < CONVERSATION_GAP_MS) {
      plan(playerId, lastAt);
      return;
    }
    const startedAt = now().toISOString();
    const previous = DiscordNote.get(playerId);
    // A post no model will ever read takes no place among the newest.
    const source = () => DiscordHelpLog.noteSource({ playerId, userId: config.userId, after: previous?.coveredUntil ?? '', until: lastAt })
      .filter((row) => !isEmptyRow(row) && takesPlace(row))
      .slice(-NOTE_SOURCE_POSTS);
    const found = source();
    // Every message of the conversation was deleted, or no model may read one.
    if (found.length === 0) return;
    const { state } = await screening.screen(found, { inTurn: true });
    if (state === 'refused' || !meter.probe(['note'])) return;
    // Read again: a check can hide a post, which lets an older one move up. That one gets no check now.
    const rows = screening.visible(source());
    if (rows.length === 0) return;

    const called = await meter.call({
      role: 'note',
      subject: { player: { id: playerId, since: startedAt } },
      system: NOTE_SYSTEM,
      messages: [{ role: 'user', content: noteContent(previous?.note ?? null, rows) }],
      schema: NOTE_SCHEMA,
      maxTokens: NOTE_MAX_TOKENS
    });
    if (called.status !== 'done') return;
    const { result } = called;
    // A /forget-me while this ran leaves nothing to write about, whatever they posted since.
    const isForgotten = DiscordBotData.isForgotten(playerId, startedAt) || DiscordNote.lastActivity(playerId, null) === null;
    const note = typeof result.output?.note === 'string' ? result.output.note.trim().slice(0, NOTE_MAX_CHARS) : '';
    if (!note) {
      log('Discord bot: the note call returned no note.');
      return;
    }
    // An /ignore-me allows no note.
    if (isForgotten || DiscordIgnoredPlayer.has(playerId)) return;
    // The note this one builds on was deleted while the model ran.
    if (previous && DiscordNote.get(playerId)?.updatedAt !== previous.updatedAt) return;
    DiscordNote.write({ playerId, note, coveredUntil: lastAt, updatedAt: now().toISOString() });
  };

  return {
    /** A player posted, or got a post: their note waits for the conversation to go quiet. */
    touch: (playerId) => {
      const lastAt = DiscordNote.lastActivity(playerId, settings().userId);
      if (lastAt) plan(playerId, lastAt);
    },

    /** Rebuild every timer a stop left: each player the bot posted to since their note last read. */
    restore: () => {
      const { userId } = settings();
      for (const playerId of DiscordNote.pending()) plan(playerId, DiscordNote.lastActivity(playerId, userId));
    },

    /** Drop a player's timer. */
    forget: clear,

    /** Drop every timer. */
    stop: () => [...timers.keys()].forEach(clear)
  };
};

module.exports = { createNoteKeeper };
