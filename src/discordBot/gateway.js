/**
 * The Discord adapter: the gateway connection, the guild command, and posting. Not unit-tested; the core,
 * `perform` and the event mapping in `events` carry the behavior.
 */

const {
  Client, Events, GatewayIntentBits, Partials, PermissionFlagsBits, MessageFlags,
  SlashCommandBuilder, InteractionContextType, RESTJSONErrorCodes, GatewayDispatchEvents, Routes
} = require('discord.js');
const DiscordHelpLog = require('../models/DiscordHelpLog');
const DiscordThread = require('../models/DiscordThread');
const { hourly } = require('../utils/hourly');
const { COMMAND, FORGET_COMMAND, IGNORE_COMMAND, perform } = require('./core');
const {
  editEvent, hasOwnMark, imagesOfMessage, isLastingFetchError, isUnknownChannel, isUnknownMessage, messageEvent, pressEvent, reactionClearEvent, reactionEvent, threadEvent,
  threadOfPacket
} = require('./events');

/** The admin command and the members' /forget-me and /ignore-me, registered to the bot's one guild. */
const commandData = () => [
  new SlashCommandBuilder()
    .setName(COMMAND)
    .setDescription('Pause or resume Morphie in #help')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((sub) => sub.setName('pause').setDescription('Stop answering in #help until resumed'))
    .addSubcommand((sub) => sub.setName('resume').setDescription('Answer in #help again, and lift a ceiling pause for today'))
    .toJSON(),
  new SlashCommandBuilder()
    .setName(FORGET_COMMAND)
    .setDescription('Delete what Morphie stores about you')
    .setContexts(InteractionContextType.Guild)
    .toJSON(),
  new SlashCommandBuilder()
    .setName(IGNORE_COMMAND)
    .setDescription('Stop Morphie from replying to you, or turn replies back on')
    .setContexts(InteractionContextType.Guild)
    .toJSON()
];

/**
 * A thread as the core's event. Only a thread not stored yet needs the message it was started on. A deleted one
 * counts as none; any other failed fetch throws, so no wrong asker is stored.
 */
const readThread = async (client, thread) => {
  let starter = null;
  if (!DiscordThread.get(thread.id)) {
    const parent = await client.channels.fetch(thread.parentId);
    try {
      starter = await parent.messages.fetch(thread.id);
    } catch (error) {
      if (error.code !== RESTJSONErrorCodes.UnknownMessage) throw error;
    }
  }

  return threadEvent(thread, starter);
};

/** Pages of history read per channel after a reconnect. */
const MISSED_PAGES = 10;
const PAGE_SIZE = 100;

/**
 * Log what #help and its active threads got while the gateway was down. Each message goes to the core as
 * missed, so it is logged and never answered. A channel with nothing logged yet starts at its thread's
 * creation, or is skipped.
 */
const logMissed = async ({ client, core, channelId, log }) => {
  const channel = await client.channels.fetch(channelId);
  const { threads } = await channel.threads.fetchActive();
  for (const each of [channel, ...threads.values()]) {
    let after = DiscordHelpLog.newestIn(each.id) ?? (each.isThread() ? each.id : null);
    for (let page = 0; after !== null && page < MISSED_PAGES; page += 1) {
      const batch = [...(await each.messages.fetch({ after, limit: PAGE_SIZE })).values()]
        .sort((a, b) => a.createdTimestamp - b.createdTimestamp);
      for (const message of batch) {
        if (!message.system) await core.handle(messageEvent(message, { missed: true }));
      }
      after = batch.length === PAGE_SIZE ? batch[batch.length - 1].id : null;
    }
  }
  log(`Discord bot: read missed #help history (${threads.size} active threads).`);
};

/** Pages of history read back per channel or thread after a fresh connect. */
const RECONCILE_PAGES = 50;

/**
 * Read a channel's history newest first, back to `oldest` or the page cap.
 *
 * @returns {{ messages: Object[], from: string|null, until: string, capped: boolean }} `from` is the oldest
 *   message read when the cap cut the read, else null
 */
const readBack = async (channel, oldest) => {
  const messages = [];
  // Discord's clock, not ours: a message posted after the first page is never in the span.
  const untilOf = () => (messages.length > 0 ? new Date(messages[0].createdTimestamp + 1).toISOString() : new Date().toISOString());
  let before = null;
  for (let page = 0; page < RECONCILE_PAGES; page += 1) {
    const batch = [...(await channel.messages.fetch({ limit: PAGE_SIZE, ...(before ? { before } : {}) })).values()]
      .sort((a, b) => b.createdTimestamp - a.createdTimestamp);
    messages.push(...batch);
    const last = batch[batch.length - 1];
    if (batch.length < PAGE_SIZE || (oldest !== null && last.createdTimestamp <= Date.parse(oldest))) {
      return { messages, from: null, until: untilOf(), capped: false };
    }
    before = last.id;
  }

  return { messages, from: new Date(messages[messages.length - 1].createdTimestamp).toISOString(), until: untilOf(), capped: true };
};

/**
 * Bring one channel or thread in line with Discord after a fresh connect.
 *
 * @param {Object} options
 * @param {string} options.id
 * @param {Object|null} options.known - The channel, when Discord just listed it
 * @param {{ oldest: string, newest: string }|null} options.span - What the log held of it before the connect
 */
const reconcileChannel = async ({ client, core, post, log, id, known, span }) => {
  let each = known;
  try {
    // Forced, because the cache may hold the state from before the disconnect.
    each ??= await client.channels.fetch(id, { force: true });
  } catch (error) {
    if (error.code !== RESTJSONErrorCodes.UnknownChannel) throw error;
    // A deleted thread took its messages with it.
    await core.handle({ type: 'threadDelete', id }, post);
    return;
  }
  // An archived thread whose row expired stays out until someone posts in it.
  if (each.isThread() && (known || DiscordThread.get(id))) {
    try {
      await core.handle(await readThread(client, each));
    } catch (error) {
      log(`Discord bot: could not read thread ${id} after reconnecting (${error.message}).`);
    }
  }
  // A channel with nothing logged yet is skipped; a new thread is read from its start.
  if (span === null && !each.isThread()) return;
  // A cached message keeps a reaction that went meanwhile.
  each.messages.cache.clear();
  const read = await readBack(each, span?.oldest ?? null);
  if (read.capped) log(`Discord bot: read ${RECONCILE_PAGES} pages of ${id} after reconnecting; deletions before ${read.from} stay.`);
  for (const message of [...read.messages].reverse()) {
    // Older messages were posted while the bot was disabled, and are not logged.
    const isNew = span === null || message.createdTimestamp > Date.parse(span.newest);
    if (message.system) continue;
    if (DiscordHelpLog.get(message.id)) {
      if (message.editedTimestamp !== null) await core.handle(editEvent(message), post);
    } else if (isNew) {
      await core.handle(messageEvent(message, { missed: true }));
    }
  }
  if (span) {
    await core.handle({
      type: 'reconcile',
      channelId: id,
      seenIds: read.messages.map((message) => message.id),
      markedIds: read.messages.filter((message) => hasOwnMark(message.reactions.cache.values())).map((message) => message.id),
      from: read.from,
      until: read.until
    }, post);
  }
};

/**
 * After a fresh connect: log what was missed, drop logged messages deleted meanwhile (HB-Q45), take the edits made meanwhile,
 * reopen a thread whose ✅ went meanwhile, refresh the threads, and look for the sources of saved answers the log lost.
 * `spans` is what the log held before the connect: a message that came since is no end of what was missed.
 *
 * @returns {Promise<Set<string>>} The channels and threads it could not read. `only` is such a set, to read those alone
 */
const reconcileMissed = async ({ client, core, post, channelId, log, spans: logged, only }) => {
  const channel = await client.channels.fetch(channelId);
  const { threads } = await channel.threads.fetchActive();
  const spans = new Map(logged.map((span) => [span.channelId, span]));
  const targets = new Map([[channel.id, channel], ...threads]);
  for (const id of [...spans.keys(), ...DiscordThread.activeIds()]) if (!targets.has(id)) targets.set(id, null);

  const unread = new Set();
  for (const [id, known] of targets) {
    if (only && !only.has(id)) continue;
    try {
      await reconcileChannel({ client, core, post, log, id, known, span: spans.get(id) ?? null });
    } catch (error) {
      log(`Discord bot: could not read ${id} after reconnecting (${error.message}).`);
      unread.add(id);
    }
  }
  await core.handle({ type: 'sources' }, post);
  log(`Discord bot: read #help history after a fresh connect (${(only ?? targets).size - unread.size} channels and threads).`);

  return unread;
};

const postingPort = (client) => ({
  openThread: async ({ channelId, messageId, name, autoArchiveMinutes }) => {
    const channel = await client.channels.fetch(channelId);
    try {
      await channel.threads.create({ startMessage: messageId, name, autoArchiveDuration: autoArchiveMinutes });
    } catch (error) {
      if (error.code !== RESTJSONErrorCodes.ThreadAlreadyCreatedForMessage) throw error;
    }
  },
  reply: async ({ channelId, messageId, content, allowedMentions, components }) => (await (await client.channels.fetch(channelId)).send({
    content,
    allowedMentions,
    components,
    reply: { messageReference: messageId, failIfNotExists: false },
    flags: MessageFlags.SuppressEmbeds
  })).id,
  send: async ({ channelId, content, allowedMentions, components }) => (
    await (await client.channels.fetch(channelId)).send({ content, allowedMentions, components, flags: MessageFlags.SuppressEmbeds })
  ).id,
  editButtons: async ({ channelId, messageId, components }) => {
    await (await client.channels.fetch(channelId)).messages.edit(messageId, { components });
  },
  edit: async ({ channelId, messageId, content, allowedMentions, components }) => {
    await (await client.channels.fetch(channelId)).messages.edit(messageId, { content, allowedMentions, components });
  },
  remove: async ({ channelId, messageId }) => {
    await (await client.channels.fetch(channelId)).messages.delete(messageId);
  },
  react: async ({ channelId, messageId, emoji }) => {
    await (await client.channels.fetch(channelId)).messages.react(messageId, emoji);
  },
  // discord.js removes only the reactions of a message it fetched first.
  unreact: ({ channelId, messageId, emoji }) => client.rest.delete(Routes.channelMessageOwnReaction(channelId, messageId, encodeURIComponent(emoji)))
});

/**
 * Connect the core to Discord.
 *
 * @param {Object} options
 * @param {ReturnType<import('./core').createBotCore>} options.core
 * @param {string} options.token - The bot token
 * @param {Function} options.settings - Returns the current `discord_bot` value
 * @param {Function} [options.log]
 * @returns {Promise<Function>} Disconnects
 */
const startGateway = async ({ core, token, settings, log = console.log }) => {
  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent,
      GatewayIntentBits.GuildMessageReactions
    ],
    partials: [Partials.Message, Partials.Channel, Partials.Reaction, Partials.User],
    allowedMentions: { parse: [], repliedUser: false }
  });

  /** A logged message's images with freshly signed links, or null when Discord will never return it. */
  const fetchImages = async ({ channelId, messageId }) => {
    try {
      const channel = await client.channels.fetch(channelId);
      return imagesOfMessage(await channel.messages.fetch({ message: messageId, force: true }));
    } catch (error) {
      if (isLastingFetchError(error)) return null;
      throw error;
    }
  };

  /** Whether the bot's ✅ is on a message, from Discord and not the cache, which keeps the last reaction after it went. */
  const fetchMark = async ({ channelId, messageId }) => (
    hasOwnMark((await client.rest.get(Routes.channelMessage(channelId, messageId))).reactions)
  );

  /** A message as an edit event, or null when it or its channel is gone; losing access to one is no deletion. */
  const fetchSource = async ({ channelId, messageId }) => {
    try {
      return editEvent(await (await client.channels.fetch(channelId)).messages.fetch({ message: messageId, force: true }));
    } catch (error) {
      if (isUnknownMessage(error) || isUnknownChannel(error)) return null;
      throw error;
    }
  };

  const port = postingPort(client);
  const post = (actions) => perform(actions, port, { botId: client.user.id, log });

  const fetchThread = async (id) => readThread(client, await client.channels.fetch(id));

  /** The role Discord made for the bot when it joined; the mention menu offers it beside the account. */
  const roleId = () => client.channels.cache.get(settings().channelId)?.guild.roles.botRoleFor(client.user)?.id ?? null;

  const guildId = () => client.channels.cache.get(settings().channelId)?.guildId ?? null;

  // A resume replays missed events, deletes included; a fresh session replays nothing, so it reconciles.
  let reading = null;
  let readingFresh = false;
  let freshWaiting = false;
  /** What the last fresh read could not read: `{ only, spans }`, or null. `only` is null for everything. */
  let unread = null;

  /** Start a read of the missed history; a fresh one takes `{ only, spans }`. */
  const read = (fresh, { only = null, spans }) => {
    const { channelId } = settings();
    const options = { client, core, post, channelId, log };
    const fail = (error) => log(`Discord bot: could not read missed history (${error.message}).`);
    reading = (fresh
      ? reconcileMissed({ ...options, spans, only }).then(
        (failed) => { unread = failed.size > 0 ? { only: failed, spans } : null; },
        (error) => {
          fail(error);
          unread = { only, spans };
        }
      )
      : logMissed(options).catch(fail)
    ).finally(() => {
      reading = null;
      if (freshWaiting) {
        freshWaiting = false;
        live(true);
      }
    });
  };

  const live = (fresh) => {
    // What the log held of an unread channel counts from before the connect that failed to read it.
    const stale = (unread?.spans ?? []).filter((span) => !unread.only || unread.only.has(span.channelId));
    const spans = DiscordHelpLog.spans().map((span) => stale.find((each) => each.channelId === span.channelId) ?? span);
    core.connected({ id: client.user?.id ?? null, at: Date.now(), fetch: fetchImages, fetchThread, fetchMark, fetchSource, roleId, guildId });
    const { channelId } = settings();
    if (!channelId || !client.user) return;
    if (reading) {
      // ClientReady follows the first ShardReady while its read runs.
      freshWaiting ||= fresh && !readingFresh;
      return;
    }
    readingFresh = fresh;
    read(fresh, { spans });
  };
  client.on(Events.ShardReady, () => live(true));
  client.on(Events.ShardResume, () => live(false));
  client.on(Events.ShardReconnecting, () => core.disconnected());
  client.on(Events.ShardDisconnect, () => core.disconnected());

  client.once(Events.ClientReady, async () => {
    live(true);
    log(`Discord bot: connected as ${client.user.tag}.`);
    const { channelId } = settings();
    if (!channelId) {
      log('Discord bot: no channelId set, so no command is registered.');
      return;
    }
    try {
      const channel = await client.channels.fetch(channelId);
      await channel.guild.commands.set(commandData());
      log(`Discord bot: /${COMMAND}, /${FORGET_COMMAND} and /${IGNORE_COMMAND} registered to ${channel.guild.name}.`);
    } catch (error) {
      log(`Discord bot: could not register the commands (${error.message}).`);
    }
  });

  client.on(Events.MessageCreate, async (message) => {
    if (message.system) return;
    try {
      await core.handle(messageEvent(message), post);
    } catch (error) {
      log(`Discord bot: a message failed (${error.message}).`);
    }
  });

  client.on(Events.MessageUpdate, async (_old, message) => {
    if (message.system || message.content === null) return;
    try {
      await core.handle(editEvent(message), post);
    } catch (error) {
      log(`Discord bot: an edit failed (${error.message}).`);
    }
  });

  const deleted = async (ids) => {
    try {
      await core.handle({ type: 'delete', ids }, post);
    } catch (error) {
      log(`Discord bot: a delete failed (${error.message}).`);
    }
  };
  client.on(Events.MessageDelete, (message) => deleted([message.id]));
  client.on(Events.MessageBulkDelete, (messages) => deleted([...messages.keys()]));

  // The raw packets: discord.js drops a thread's update or delete when the thread is not cached, such as an archived one.
  const threadChanged = async (packet) => {
    const thread = threadOfPacket(packet);
    if (thread.parentId === null || thread.parentId !== settings().channelId) return;
    try {
      await core.handle(await readThread(client, thread));
    } catch (error) {
      log(`Discord bot: a thread change failed (${error.message}).`);
    }
  };
  client.ws.on(GatewayDispatchEvents.ThreadCreate, threadChanged);
  client.ws.on(GatewayDispatchEvents.ThreadUpdate, threadChanged);
  client.ws.on(GatewayDispatchEvents.ThreadDelete, async ({ id }) => {
    try {
      await core.handle({ type: 'threadDelete', id }, post);
    } catch (error) {
      log(`Discord bot: a thread delete failed (${error.message}).`);
    }
  });

  // Partials carry the message id, the emoji and the user id, so reactions on replies out of the cache arrive too.
  const reacted = async (event) => {
    try {
      await core.handle(event, post);
    } catch (error) {
      log(`Discord bot: a reaction failed (${error.message}).`);
    }
  };
  client.on(Events.MessageReactionAdd, (reaction, user) => reacted(reactionEvent(reaction, user, true)));
  client.on(Events.MessageReactionRemove, (reaction, user) => reacted(reactionEvent(reaction, user, false)));
  client.on(Events.MessageReactionRemoveAll, (message) => reacted(reactionClearEvent(message)));
  client.on(Events.MessageReactionRemoveEmoji, (reaction) => reacted(reactionClearEvent(reaction.message, reaction.emoji)));

  client.on(Events.InteractionCreate, async (interaction) => {
    if (!interaction.isButton()) return;
    const update = ({ components }) => (components === null ? interaction.deferUpdate() : interaction.update({ components }));
    const respond = ({ content }) => interaction.reply({ content, flags: MessageFlags.Ephemeral });
    try {
      await core.handle(pressEvent(interaction), (actions) => perform(actions, { ...port, update, respond }, { botId: client.user.id, log }));
    } catch (error) {
      log(`Discord bot: a button press failed (${error.message}).`);
    }
  });

  client.on(Events.InteractionCreate, async (interaction) => {
    if (!interaction.isChatInputCommand() || ![COMMAND, FORGET_COMMAND, IGNORE_COMMAND].includes(interaction.commandName)) return;
    try {
      await core.handle({
        type: 'command',
        name: interaction.commandName,
        subcommand: interaction.options.getSubcommand(false),
        userId: interaction.user.id,
        isAdmin: interaction.inGuild() && interaction.memberPermissions?.has(PermissionFlagsBits.Administrator) === true
      }, (actions) => perform(actions, {
        ...port, respond: ({ content }) => interaction.reply({ content, flags: MessageFlags.Ephemeral })
      }, { botId: client.user.id, log }));
    } catch (error) {
      log(`Discord bot: /${interaction.commandName} failed (${error.message}).`);
    }
  });

  client.on(Events.Error, (error) => log(`Discord bot: gateway error (${error.message}).`));

  await client.login(token);

  const judging = hourly(async () => {
    // A thread is quiet only when the history missed while offline says so too.
    while (reading) await reading;
    if (unread && settings().channelId) {
      // A fresh connect meanwhile still gets its own read.
      readingFresh = false;
      read(true, unread);
      while (reading) await reading;
    }
    try {
      await core.handle({ type: 'hour' }, post);
    } catch (error) {
      log(`Discord bot: the hourly thread run failed (${error.message}).`);
    }
  });

  return () => {
    clearInterval(judging);
    return client.destroy();
  };
};

module.exports = { startGateway };
