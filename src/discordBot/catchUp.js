const DiscordHelpLog = require('../models/DiscordHelpLog');
const DiscordThread = require('../models/DiscordThread');
const { DAY_MS } = require('../config/time');
const { idAt, isAfter } = require('./conversations');

/** How many posts one page of history holds, Discord's most. */
const PAGE_SIZE = 100;

const byId = (a, b) => (isAfter(a, b) ? 1 : -1);

/** Whether an edit is at least as new as another one. A post without an edit counts as the oldest. */
const isAtLeastAsNew = (edit, other) => (edit.editedAt ?? 0) >= (other.editedAt ?? 0);

const oldestFirst = (posts) => [...posts].sort((a, b) => byId(a.id, b.id));

/**
 * Catch-up: the read of #help history the bot missed, which brings its log in line with Discord. It decides what to read
 * and when, and tells the core what it found. The core keeps what each event means. One read runs at a time.
 *
 * Each channel has a moment from a connect until a read brings it in line: the logged post after which one that is not
 * logged was missed, or null when nothing was logged, or only the bot's posts in a thread. Posts logged live since, and
 * later connects, do not move it. Only null in #help gives way to a later connect: it counts no post as missed, so a
 * newer moment loses none.
 *
 * Posts are ordered by their Discord ids, which carry Discord's clock. The log's times mix that clock with ours.
 *
 * A history channel is `{ id, isThread, readThread, page, has }`:
 * - `readThread()` → the thread as the core's `thread` event, as it is now
 * - `page({ before, after, limit })` → up to `limit` posts next to a post id, or the newest ones. It throws when the bot
 *   may not read the history, which Discord itself answers with an empty page
 * - `has(id)` → whether Discord holds a post. False only when Discord says that it does not exist
 *
 * A post is a copy, `{ id, isSystem, isMarked, message, edit }`; `isMarked` is whether the bot's own ✅ is on it, and the
 * other two are the core's events for it. A live edit after the copy was made comes through `edited`.
 *
 * @param {Object} deps
 * @param {ReturnType<import('./core').createBotCore>} deps.core
 * @param {Object} deps.history
 * @param {Function} deps.history.channels - `(helpId)` → #help first, then its active threads
 * @param {Function} deps.history.channel - `(id)` → a channel or thread, or null when Discord no longer knows it
 * @param {Function} deps.post - Performs the core's actions
 * @param {Function} deps.settings - Returns the current `discord_bot` value
 * @param {Function} [deps.now] - Returns the current Date
 * @param {Function} deps.log
 */
const createCatchUp = ({ core, history, post, settings, now = () => new Date(), log }) => {
  let reading = null;
  let isFreshWaiting = false;
  /** The open moments by channel id. */
  const moments = new Map();
  /** Whether a channel that `moments` lacks is open too, with nothing logged: no list of threads came since the connect. */
  let areOthersOpen = false;
  /** The newest live edit of each post since the running reads began, by post id: a page can hold an older text. */
  const liveEdits = new Map();

  /** The ✅ of solved threads that a read found gone and the core does not know of yet, by thread id. */
  const lostMarks = new Map();

  const helpChannelId = () => settings().channelId || null;

  const isOpen = (id) => areOthersOpen || moments.has(id);

  /**
   * Take the moment of each channel that has none open, and of #help when its open one is null.
   *
   * @param {string} helpId
   * @returns {Set<string>|null} The channels it opened, or null when every one was open
   */
  const openMoments = (helpId) => {
    const opened = areOthersOpen ? null : new Set();
    for (const { channelId, momentId } of DiscordHelpLog.moments(helpId)) {
      const wasOpen = isOpen(channelId);
      const openId = moments.get(channelId) ?? null;
      const isTaken = !wasOpen || (channelId === helpId && openId === null);
      moments.set(channelId, isTaken ? momentId : openId);
      if (!wasOpen) opened.add(channelId);
    }
    areOthersOpen = true;
    return opened;
  };

  /** The channel is in line. While a fresh connect waits, a read that began before it proves nothing. */
  const close = (id) => { if (!isFreshWaiting) moments.delete(id); };

  /** The threads are known, so `moments` now names every open channel: `ids`, and those that it held before. */
  const nameOpen = (ids) => {
    if (isFreshWaiting) return;
    for (const id of ids) if (!moments.has(id)) moments.set(id, null);
    areOthersOpen = false;
  };

  /** The id after which a post counts as missed, never one past the retention period. Null when none does. */
  const missedAfter = (channel) => {
    const momentId = moments.get(channel.id) ?? null;
    if (momentId === null && !channel.isThread) return null;
    const retainedId = idAt(now().getTime() - settings().retentionDays * DAY_MS);

    return momentId !== null && isAfter(momentId, retainedId) ? momentId : retainedId;
  };

  /** The live edit of a post, unless its copy holds a newer one. */
  const liveEditOf = ({ id, edit }) => {
    const live = liveEdits.get(id);

    return live && isAtLeastAsNew(live, edit) ? live : null;
  };

  /** A post as the core's `message` event, with its newest text. */
  const messageOf = (each) => {
    const live = liveEditOf(each);

    return live ? { ...each.message, content: live.content, images: live.images, moreImages: live.moreImages } : each.message;
  };

  const logUnread = (id, error) => log(`Discord bot: could not read ${id} after reconnecting (${error.message}).`);

  /** Log what one channel or thread got since its moment. */
  const readChannelNewer = async (channel) => {
    const found = [];
    let after = missedAfter(channel);
    while (after !== null) {
      const posts = oldestFirst(await channel.page({ after, limit: PAGE_SIZE }));
      found.push(...posts.filter(({ isSystem }) => !isSystem));
      after = posts.length === PAGE_SIZE ? posts.at(-1).id : null;
    }
    for (const each of found) if (!DiscordHelpLog.get(each.id)) await core.handle(messageOf(each));
  };

  /**
   * Log what #help and its active threads got since their moments.
   *
   * @param {string} helpId
   * @param {Set<string>|null} opened - The channels this resume opened, to which it adds the new threads. Null when every
   *   one was open: those need a full read
   */
  const readNewer = async (helpId, opened) => {
    const channels = await history.channels(helpId);
    if (opened) {
      const ids = new Set(channels.map(({ id }) => id));
      for (const id of opened) if (!ids.has(id)) close(id);
      for (const id of ids) if (!moments.has(id)) opened.add(id);
      nameOpen(ids);
    }
    let count = 0;
    for (const channel of channels) {
      try {
        await readChannelNewer(channel);
        if (opened?.has(channel.id)) close(channel.id);
        count += 1;
      } catch (error) {
        logUnread(channel.id, error);
      }
    }
    log(`Discord bot: read missed #help history after a resume (${count} channels and threads).`);
  };

  /**
   * A channel's history from its newest post back to `oldestId`.
   *
   * @param {Object} channel
   * @param {string} oldestId
   * @param {Function} take - Receives each post, newest first
   */
  const readBack = async (channel, oldestId, take) => {
    let before = null;
    for (;;) {
      const posts = oldestFirst(await channel.page({ before, limit: PAGE_SIZE })).reverse();
      posts.forEach(take);
      if (posts.length < PAGE_SIZE || !isAfter(posts.at(-1).id, oldestId)) return;
      before = posts.at(-1).id;
    }
  };

  /**
   * Tell the core of each lost ✅ whose thread is in line, so that the reopening covers the posts the thread got. The
   * others wait for the read of theirs. While the bot is offline all of them wait, because any thread can get posts.
   */
  const giveLostMarks = async () => {
    for (const [threadId, mark] of lostMarks) {
      if (isOpen(threadId) || !core.isLive()) continue;
      try {
        await core.handle({ type: 'unmarked', ...mark }, post);
        lostMarks.delete(threadId);
      } catch (error) {
        log(`Discord bot: could not reopen ${threadId} after reconnecting (${error.message}).`);
      }
    }
  };

  /**
   * Bring one channel or thread in line with Discord. Nothing goes to the core until its history is complete. A ✅ that
   * is gone waits in `lostMarks`: it is often on a question in #help, and its thread is read later.
   *
   * @param {string} id
   * @param {Object|null} listed - The channel, when Discord just listed it
   */
  const readChannel = async (id, listed) => {
    const channel = listed ?? await history.channel(id);
    if (channel === null) {
      // A deleted thread took its posts with it.
      await core.handle({ type: 'threadDelete', id }, post);
      return;
    }
    // Taken before the first page, so a post that comes during the read never counts as missing.
    const logged = DiscordHelpLog.idsIn(id);
    const afterId = missedAfter(channel);
    const isNew = (postId) => afterId !== null && isAfter(postId, afterId);
    // The moment's own post can be gone, so the oldest logged one can be newer.
    const [oldestId] = [logged[0], afterId].filter(Boolean).sort(byId);
    if (!oldestId) return;

    const marks = DiscordThread.marksIn(id).map((mark) => ({ ...mark, rulings: core.rulingsOf(mark.threadId) }));
    const unseen = new Set(logged);
    const unmarked = new Set();
    const found = [];
    await readBack(channel, oldestId, (each) => {
      unseen.delete(each.id);
      if (each.isSystem) return;
      if (!each.isMarked) unmarked.add(each.id);
      if (isNew(each.id) || each.edit.editedAt !== null) found.push(each);
    });
    // One reopened during the read can lack its ✅ because the bot took it off.
    const isSolved = new Set(DiscordThread.marksIn(id).map(({ threadId }) => threadId));
    const lost = marks.filter(({ threadId, messageId }) => unmarked.has(messageId) && isSolved.has(threadId));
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
        // The core took a live edit when it came.
        if (each.edit.editedAt !== null && !liveEditOf(each)) await core.handle(each.edit, post);
      } else if (isNew(each.id)) {
        await core.handle(messageOf(each));
      }
    }
    for (const mark of lost) lostMarks.set(mark.threadId, mark);
  };

  /**
   * Read each open channel in full. After a connect those are #help, its active threads, and every channel or thread the
   * log knows.
   *
   * @param {string} helpId
   */
  const readFull = async (helpId) => {
    const areAllOpen = areOthersOpen;
    const openIds = [...moments.keys()];
    const listed = new Map((await history.channels(helpId)).map((channel) => [channel.id, channel]));
    const ids = new Set(openIds);
    if (areAllOpen) {
      // The log can hold a thread that opened since the connect and is archived by now.
      const known = [...DiscordHelpLog.moments(helpId).map(({ channelId }) => channelId), ...DiscordThread.activeIds()];
      for (const id of [...listed.keys(), ...known]) ids.add(id);
      nameOpen(ids);
    }

    let count = 0;
    for (const id of ids) {
      try {
        await readChannel(id, listed.get(id) ?? null);
        close(id);
        count += 1;
      } catch (error) {
        logUnread(id, error);
      }
    }
    await giveLostMarks();
    await core.handle({ type: 'sources' }, post);
    log(`Discord bot: read #help history in full (${count} channels and threads).`);
  };

  /** Run one read, then the full read that a fresh connect meanwhile waits for. */
  const run = (read) => {
    reading = read.catch((error) => log(`Discord bot: could not read missed history (${error.message}).`)).finally(() => {
      reading = null;
      const helpId = isFreshWaiting ? helpChannelId() : null;
      isFreshWaiting = false;
      if (helpId) run(readFull(helpId));
      else liveEdits.clear();
    });
  };

  const readsEnd = async () => { while (reading) await reading; };

  return {
    /** Someone edited a post live: `edit` is the core's event, which the core gets too. */
    edited: (edit) => {
      const held = liveEdits.get(edit.id);
      if (reading && (!held || isAtLeastAsNew(edit, held))) liveEdits.set(edit.id, edit);
    },

    /** The bot connected with a new session: Discord replays nothing of what it missed. Resolves once no read runs. */
    freshConnect: () => {
      const helpId = helpChannelId();
      if (helpId) {
        openMoments(helpId);
        if (reading) isFreshWaiting = true;
        else run(readFull(helpId));
      }
      return readsEnd();
    },

    /**
     * The bot connected and its session goes on: Discord replays what it missed, so a read that runs is enough. Resolves
     * once no read runs.
     */
    resumed: () => {
      const helpId = helpChannelId();
      if (helpId && !reading) run(readNewer(helpId, openMoments(helpId)));
      return readsEnd();
    },

    /** For the hourly run: wait for the reads, then read each channel in full that is still open, and give the marks still owed. */
    settle: async () => {
      await readsEnd();
      const helpId = helpChannelId();
      // Another hourly run can have waited too, and started the read first.
      if (helpId && !reading) {
        if (areOthersOpen || moments.size > 0) run(readFull(helpId));
        else if (lostMarks.size > 0) run(giveLostMarks());
      }
      await readsEnd();
    }
  };
};

module.exports = { createCatchUp };
