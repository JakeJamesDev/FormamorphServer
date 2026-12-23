import { createRequire } from 'module';
import { db } from './context.js';
import { ANNA, BOT, CHECK, CONNECTED_AT, GUILD, HELP, MINUTE, at, makeBot, refusal } from './discordStaffFixture.js';

const require = createRequire(import.meta.url);
const Setting = require('../src/models/Setting');
const { DISCORD_BOT } = require('../src/config/discordBot');
const { createCatchUp } = require('../src/discordBot/catchUp');
const { editEvent, messageEvent, threadEvent } = require('../src/discordBot/events');

/**
 * A Discord with a history that the bot can miss a part of, for the Catch-up tests. Its ids encode their time, its
 * pages are Discord's, and each thread on a message starts with a system message.
 */

const DISCORD_EPOCH_MS = 1420070400000;
const OTHER_BOT = '723456789012345678';
const MISSING_ACCESS = refusal(50001, 'Missing Access');

const makeHistory = () => {
  let made = 0;
  const discord = {
    messages: new Map(),
    threads: new Map(),
    /** Discord's own clock, in epoch milliseconds. */
    ms: CONNECTED_AT,
    /** False while the bot lacks Read Message History: pages are empty, with no error. */
    isReadable: true,
    /** Errors by what fails: a channel or thread id, `threads` for the list, or `state` for the state of a thread alone. */
    failing: {},
    /** `(channelId, page)` each, before Discord makes a page and while the page is on its way; pages count from 1. */
    onRequest: async () => {},
    onResponse: async () => {},
    /** Runs while the list of threads is on its way. */
    onList: async () => {},
    /** The channel or thread of each page that was asked for. */
    pages: []
  };

  const isThread = (channelId) => discord.threads.has(channelId);
  discord.add = ({ channelId = HELP, authorId, content = '', replyTo = null, isSystem = false, isBot = false, components, attachments = new Map() }) => {
    made += 1;
    const id = String((BigInt(discord.ms - DISCORD_EPOCH_MS) << 22n) + BigInt(made));
    const message = {
      id, channelId, channel: { isThread: () => isThread(channelId), parentId: isThread(channelId) ? HELP : null },
      author: { id: authorId, bot: isBot || authorId === BOT }, content, system: isSystem, components, attachments,
      reference: replyTo ? { type: 0, messageId: replyTo } : null, createdTimestamp: discord.ms, editedTimestamp: null, marks: new Set()
    };
    discord.messages.set(id, message);
    return message;
  };
  discord.startThread = (id, { name = 'LM Studio', ownerId = BOT } = {}) => {
    discord.threads.set(id, { id, parentId: HELP, ownerId, name, archived: false });
    discord.add({ channelId: id, authorId: ownerId, isSystem: true });
  };
  discord.in = (channelId) => [...discord.messages.values()].filter((message) => message.channelId === channelId);

  const find = (channelId, id) => {
    const message = discord.messages.get(id);
    if (message?.channelId !== channelId) throw refusal(10008, 'Unknown Message');
    return message;
  };
  const threadOf = (id) => threadEvent(discord.threads.get(id), discord.messages.get(id) ?? null);

  // A copy, as the gateway's adapter gives: an edit after it does not show.
  const postOf = (message) => ({
    id: message.id,
    isSystem: message.system,
    isMarked: message.marks.has(BOT),
    message: messageEvent(message, { missed: true }),
    edit: editEvent(message)
  });
  const channelOf = (id) => {
    let asked = 0;
    return {
      id,
      isThread: isThread(id),
      readThread: async () => {
        if (discord.failing.state) throw discord.failing.state;
        return threadOf(id);
      },
      page: async ({ before = null, after = null, limit }) => {
        asked += 1;
        const page = asked;
        discord.pages.push(id);
        await discord.onRequest(id, page);
        if (BigInt(after ?? 0) < 0n) throw refusal(50035, 'Invalid Form Body');
        if (discord.failing[id]) throw discord.failing[id];
        const held = discord.isReadable ? discord.in(id) : [];
        const found = after === null
          ? held.filter((message) => before === null || BigInt(message.id) < BigInt(before)).slice(-limit)
          : held.filter((message) => BigInt(message.id) > BigInt(after)).slice(0, limit);
        const posts = found.reverse().map(postOf);
        await discord.onResponse(id, page);
        return posts;
      },
      has: async (messageId) => {
        if (!discord.isReadable) throw MISSING_ACCESS;
        if (discord.failing[id]) throw discord.failing[id];
        return discord.messages.get(messageId)?.channelId === id;
      }
    };
  };
  discord.history = {
    channels: async (helpId) => {
      if (discord.failing.threads) throw discord.failing.threads;
      const listed = [helpId, ...[...discord.threads.values()].filter(({ archived }) => !archived).map(({ id }) => id)].map(channelOf);
      await discord.onList();
      return listed;
    },
    channel: async (id) => {
      if (discord.failing[id]) throw discord.failing[id];
      return id === HELP || isThread(id) ? channelOf(id) : null;
    }
  };

  const post = async ({ channelId, messageId = null, content, components }) => (
    discord.add({ channelId, authorId: BOT, content, replyTo: messageId, components }).id
  );
  discord.port = {
    // A message has at most one thread, and the gateway goes on with the one that is there.
    openThread: async ({ messageId, name }) => { if (!isThread(messageId)) discord.startThread(messageId, { name }); },
    reply: post,
    send: post,
    edit: async ({ channelId, messageId, content, components }) => { Object.assign(find(channelId, messageId), { content, components }); },
    remove: async ({ channelId, messageId }) => { discord.messages.delete(find(channelId, messageId).id); },
    react: async ({ channelId, messageId, emoji }) => { if (emoji === CHECK) find(channelId, messageId).marks.add(BOT); },
    unreact: async ({ channelId, messageId }) => { find(channelId, messageId).marks.delete(BOT); },
    editButtons: async ({ channelId, messageId, components }) => { find(channelId, messageId).components = components; }
  };
  discord.reads = {
    guildId: () => GUILD,
    fetchThread: async (id) => threadOf(id),
    fetchMark: async ({ channelId, messageId }) => find(channelId, messageId).marks.has(BOT),
    fetchSource: async ({ channelId, messageId }) => {
      if (!discord.isReadable) throw MISSING_ACCESS;
      return discord.messages.get(messageId)?.channelId === channelId ? editEvent(discord.messages.get(messageId)) : null;
    }
  };

  return discord;
};

/** Set Discord's clock and ours, which runs `ahead` milliseconds before Discord's. */
const time = (bot, minutes, ahead = 0) => {
  bot.discord.ms = CONNECTED_AT + minutes * MINUTE;
  at(minutes + ahead / MINUTE);
};

/** Connect the bot at `minutes`, and wait for the reads. With `isResume`, the session goes on. */
const connect = (bot, minutes, { isResume = false } = {}) => {
  time(bot, minutes);
  bot.isOnline = true;
  bot.core.connected({ id: BOT, at: bot.discord.ms, ...bot.discord.reads });
  return isResume ? bot.catchUp.resumed() : bot.catchUp.freshConnect();
};

const drop = (bot) => {
  bot.isOnline = false;
  bot.core.disconnected();
};

/** A connected bot with an empty #help. */
const online = async (options) => {
  const bot = makeBot({ ...options, discord: makeHistory() });
  /** The ids of the posts Catch-up gave the core as missed. */
  bot.missed = [];
  /** The text of each post and edit that Catch-up gave the core. */
  bot.given = [];
  /** `(event)`, while the core is busy with an event of Catch-up. */
  bot.onGiven = async () => {};
  bot.catchUp = createCatchUp({
    core: {
      ...bot.core,
      handle: async (event, post) => {
        if (event.type === 'message') bot.missed.push(event.id);
        if (event.type === 'message' || event.type === 'edit') bot.given.push(event.content);
        const actions = await bot.core.handle(event, post);
        await bot.onGiven(event);
        return actions;
      }
    },
    history: bot.discord.history,
    post: bot.post,
    settings: () => Setting.get(DISCORD_BOT),
    now: () => new Date(bot.discord.ms),
    log: (line) => bot.logs.push(line)
  });
  await connect(bot, 0);
  return bot;
};

/** Someone posts at `minutes`. The bot hears of it only while it is connected. Returns the message's id. */
const says = async (bot, minutes, content, { ahead = 0, ...message } = {}) => {
  time(bot, minutes, ahead);
  const posted = bot.discord.add({ authorId: ANNA, content, ...message });
  if (bot.isOnline && !posted.system) await bot.handle(messageEvent(posted));
  return posted.id;
};

/** Someone deletes messages. */
const removes = async (bot, ...ids) => {
  for (const id of ids) bot.discord.messages.delete(id);
  if (bot.isOnline) await bot.handle({ type: 'delete', ids });
};

/** Someone edits a message at `minutes`. A live edit goes to Catch-up and to the core, as the gateway sends it. */
const edits = async (bot, minutes, id, content, changes = {}) => {
  time(bot, minutes);
  const message = Object.assign(bot.discord.messages.get(id), { content, editedTimestamp: bot.discord.ms, ...changes });
  if (!bot.isOnline) return;
  const edit = editEvent(message);
  bot.catchUp.edited(edit);
  await bot.handle(edit);
};

/** Anna opens a thread by hand on a message of hers. */
const opensThread = async (bot, id) => {
  bot.discord.startThread(id, { ownerId: ANNA });
  if (bot.isOnline) await bot.handle(await bot.discord.reads.fetchThread(id));
};

/** Posts of another bot, one each `gap` milliseconds: history holds them, and the log never does. */
const chatter = (bot, minutes, count, { channelId = HELP, gap = 1000 } = {}) => {
  for (let i = 0; i < count; i += 1) {
    time(bot, minutes + (i * gap) / MINUTE);
    bot.discord.add({ channelId, authorId: OTHER_BOT, isBot: true, content: 'Beep.' });
  }
};

/** The hourly run, as the gateway makes it. */
const hourly = async (bot, minutes) => {
  time(bot, minutes);
  await bot.catchUp.settle();
  await bot.handle({ type: 'hour' });
};

/** Every logged id of a channel or thread, oldest first. */
const loggedIn = (channelId) => db.prepare('SELECT message_id FROM discord_help_log WHERE channel_id = ? ORDER BY CAST(message_id AS INTEGER)')
  .all(channelId).map((row) => row.message_id);
const textOf = (id) => db.prepare('SELECT content FROM discord_help_log WHERE message_id = ?').get(id)?.content;

/** A promise with its `release`, and `reached`, which resolves once something waits for it. */
const hold = () => {
  const held = {};
  held.released = new Promise((resolve) => { held.release = resolve; });
  held.reached = new Promise((resolve) => {
    held.wait = () => {
      resolve();
      return held.released;
    };
  });
  return held;
};

export {
  MISSING_ACCESS, chatter, connect, drop, edits, hold, hourly, loggedIn, online, opensThread, removes, says, textOf, time
};
