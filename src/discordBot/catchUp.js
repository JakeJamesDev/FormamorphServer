const DiscordHelpLog = require('../models/DiscordHelpLog');
const DiscordThread = require('../models/DiscordThread');
const { isAfter } = require('./conversations');

/** How many posts one page of history holds, Discord's most. */
const PAGE_SIZE = 100;

/** Pages of missed posts a resume reads per channel. */
const RESUME_PAGES = 10;

const byId = (a, b) => (isAfter(a, b) ? 1 : -1);

const oldestFirst = (posts) => [...posts].sort((a, b) => byId(a.id, b.id));

/**
 * Catch-up: the read of #help history the bot missed, which brings its log in line with Discord. It decides what to read
 * and when, and tells the core what it found. The core keeps what each event means. One read runs at a time.
 *
 * Posts are ordered by their Discord ids, which carry Discord's clock. The log's times mix that clock with ours.
 *
 * A history channel is `{ id, isThread, readThread, page, has }`:
 * - `readThread()` → the thread as the core's `thread` event, as it is now
 * - `page({ before, after, limit })` → up to `limit` posts next to a post id, or the newest ones. It throws when the bot
 *   may not read the history, which Discord itself answers with an empty page
 * - `has(id)` → whether Discord holds a post. False only when Discord says that it does not exist
 *
 * A post is `{ id, isSystem, isMarked, toMessage, toEdit }`; `isMarked` is whether the bot's own ✅ is on it, and the two
 * functions give it as the core's `message` and `edit` events, as it is when they are called.
 *
 * @param {Object} deps
 * @param {ReturnType<import('./core').createBotCore>} deps.core
 * @param {Object} deps.history
 * @param {Function} deps.history.channels - `(helpId)` → #help first, then its active threads
 * @param {Function} deps.history.channel - `(id)` → a channel or thread, or null when Discord no longer knows it
 * @param {Function} deps.post - Performs the core's actions
 * @param {Function} deps.channelId - Returns the id of #help, or null
 * @param {Function} deps.log
 */
const createCatchUp = ({ core, history, post, channelId, log }) => {
  let reading = null;
  let isReadingFresh = false;
  let isFreshWaiting = false;
  /** What the last full read could not read: `{ only, spans }`, or null. `only` is null for everything. */
  let unread = null;

  /** Log what #help and its active threads got since the newest logged post of each. */
  const readNewer = async (helpId) => {
    const channels = await history.channels(helpId);
    for (const channel of channels) {
      // With nothing logged, a thread starts at its creation, and #help is skipped.
      let after = DiscordHelpLog.newestIn(channel.id) ?? (channel.isThread ? channel.id : null);
      for (let page = 0; after !== null && page < RESUME_PAGES; page += 1) {
        const posts = oldestFirst(await channel.page({ after, limit: PAGE_SIZE }));
        for (const each of posts) if (!each.isSystem) await core.handle(each.toMessage());
        after = posts.length === PAGE_SIZE ? posts.at(-1).id : null;
      }
    }
    log(`Discord bot: read missed #help history (${channels.length - 1} active threads).`);
  };

  /**
   * A channel's history from its newest post back to `oldestId`, or to its start when that is null.
   *
   * @param {Object} channel
   * @param {string|null} oldestId
   * @param {Function} take - Receives each post, newest first
   */
  const readBack = async (channel, oldestId, take) => {
    let before = null;
    for (;;) {
      const posts = oldestFirst(await channel.page({ before, limit: PAGE_SIZE })).reverse();
      posts.forEach(take);
      if (posts.length < PAGE_SIZE || (oldestId !== null && !isAfter(posts.at(-1).id, oldestId))) return;
      before = posts.at(-1).id;
    }
  };

  /**
   * Bring one channel or thread in line with Discord. Nothing goes to the core until its history is complete.
   *
   * @param {string} id
   * @param {Object|null} listed - The channel, when Discord just listed it
   * @param {{ oldestId: string, newestId: string }|null} span - What the log held of it before the connect
   */
  const readChannel = async (id, listed, span) => {
    const channel = listed ?? await history.channel(id);
    if (channel === null) {
      // A deleted thread took its posts with it.
      await core.handle({ type: 'threadDelete', id }, post);
      return;
    }
    // Taken before the first page, so a post that comes during the read never counts as missing.
    const logged = DiscordHelpLog.idsIn(id);
    if (!channel.isThread && logged.length === 0 && span === null) return;
    // With nothing logged before the connect, a thread is read from its start.
    const oldestId = channel.isThread && span === null ? null : [span?.oldestId, logged[0]].filter(Boolean).sort(byId)[0];
    const isNew = (postId) => (span === null ? channel.isThread : isAfter(postId, span.newestId));

    const unseen = new Set(logged);
    const unmarkedIds = [];
    const found = [];
    await readBack(channel, oldestId, (each) => {
      unseen.delete(each.id);
      if (each.isSystem) return;
      if (!each.isMarked) unmarkedIds.push(each.id);
      if (isNew(each.id) || each.toEdit().editedAt !== null) found.push(each);
    });
    // Each one, because a history that was cut short lacks deleted posts and others alike.
    const missing = [...unseen];
    for (const postId of missing) {
      if (await channel.has(postId)) throw new Error('its history lacks a post that Discord still has');
    }

    // An archived thread whose row expired stays out until someone posts in it.
    if (channel.isThread && (listed || DiscordThread.get(id))) {
      try {
        await core.handle(await channel.readThread());
      } catch (error) {
        log(`Discord bot: could not read thread ${id} after reconnecting (${error.message}).`);
      }
    }
    // After the thread, whose row notes an erased answer. Before the new posts, so no reply is paired with a deleted question.
    if (missing.length > 0) await core.handle({ type: 'missing', ids: missing }, post);
    for (const each of found.reverse()) {
      if (DiscordHelpLog.get(each.id)) {
        const edit = each.toEdit();
        if (edit.editedAt !== null) await core.handle(edit, post);
      } else if (isNew(each.id)) {
        await core.handle(each.toMessage());
      }
    }
    // Last, because a reopening covers the newest logged post.
    await core.handle({ type: 'unmarked', channelId: id, ids: unmarkedIds }, post);
  };

  /**
   * Read #help, its active threads, and every channel or thread the log knows.
   *
   * @param {string} helpId
   * @param {{ only: Set<string>|null, spans: Object[] }} read - `only` names the channels to read, or is null for all.
   *   `spans` is what the log held before the connect: a post that came since is no end of what was missed
   * @returns {Promise<Set<string>>} The channels and threads it could not read
   */
  const readAll = async (helpId, { only, spans: logged }) => {
    const spans = new Map(logged.map((span) => [span.channelId, span]));
    const targets = new Map((await history.channels(helpId)).map((channel) => [channel.id, channel]));
    for (const id of [...spans.keys(), ...DiscordThread.activeIds()]) if (!targets.has(id)) targets.set(id, null);

    const failed = new Set();
    for (const [id, listed] of targets) {
      if (only && !only.has(id)) continue;
      try {
        await readChannel(id, listed, spans.get(id) ?? null);
      } catch (error) {
        log(`Discord bot: could not read ${id} after reconnecting (${error.message}).`);
        failed.add(id);
      }
    }
    await core.handle({ type: 'sources' }, post);
    log(`Discord bot: read #help history after a fresh connect (${(only ?? targets).size - failed.size} channels and threads).`);

    return failed;
  };

  const logFailure = (error) => log(`Discord bot: could not read missed history (${error.message}).`);

  /** Run one read, then the full read that a fresh connect meanwhile waits for. */
  const run = (isFresh, read) => {
    isReadingFresh = isFresh;
    reading = read.finally(() => {
      reading = null;
      if (isFreshWaiting) {
        isFreshWaiting = false;
        begin(true);
      }
    });
  };

  const readFull = (helpId, read) => readAll(helpId, read).then(
    (failed) => { unread = failed.size > 0 ? { only: failed, spans: read.spans } : null; },
    (error) => {
      logFailure(error);
      unread = read;
    }
  );

  const begin = (isFresh) => {
    const helpId = channelId();
    if (!helpId) return;
    if (reading) {
      // discord.js reports a first connect twice, the second time while its read runs.
      isFreshWaiting ||= isFresh && !isReadingFresh;
      return;
    }
    if (!isFresh) {
      run(false, readNewer(helpId).catch(logFailure));
      return;
    }
    // What the log held of an unread channel counts from before the connect that failed to read it.
    const stale = (unread?.spans ?? []).filter((span) => !unread.only || unread.only.has(span.channelId));
    const spans = DiscordHelpLog.spans().map((span) => stale.find((each) => each.channelId === span.channelId) ?? span);
    run(true, readFull(helpId, { only: null, spans }));
  };

  const readsEnd = async () => { while (reading) await reading; };

  return {
    /** The bot connected with a new session: Discord replays nothing of what it missed. Resolves once no read runs. */
    freshConnect: () => {
      begin(true);
      return readsEnd();
    },

    /** The bot connected and its session goes on: Discord replays what it missed. Resolves once no read runs. */
    resumed: () => {
      begin(false);
      return readsEnd();
    },

    /** For the hourly run: wait for the reads, then read again what the last full read could not. */
    settle: async () => {
      await readsEnd();
      const helpId = channelId();
      if (!unread || !helpId) return;
      // Not as a fresh one, so a fresh connect meanwhile still gets its own read.
      run(false, readFull(helpId, unread));
      await readsEnd();
    }
  };
};

module.exports = { createCatchUp };
