/**
 * The Discord adapter: the gateway connection, the guild command, reading history, and posting. Not unit-tested; the
 * core, Catch-up, `perform` and the event mapping in `events` carry the behavior.
 */

const {
  Client, Events, GatewayIntentBits, Partials, PermissionFlagsBits, MessageFlags,
  SlashCommandBuilder, InteractionContextType, RESTJSONErrorCodes, GatewayDispatchEvents, Routes
} = require('discord.js');
const DiscordThread = require('../models/DiscordThread');
const { hourly } = require('../utils/hourly');
const { createCatchUp } = require('./catchUp');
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

/** A channel's history as Catch-up reads it. */
const historyChannel = (client, channel) => ({
  id: channel.id,
  isThread: channel.isThread(),
  readThread: () => readThread(client, channel),
  page: async ({ before = null, after = null, limit }) => {
    // Without Read Message History, Discord answers with an empty history, not an error.
    if (!channel.permissionsFor(client.user)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory])) {
      throw new Error('the bot may not read its history');
    }
    // A cached message keeps a reaction that went meanwhile.
    if (before === null && after === null) channel.messages.cache.clear();
    const messages = await channel.messages.fetch({ limit, ...(before && { before }), ...(after && { after }) });

    return [...messages.values()].map((message) => ({
      id: message.id,
      isSystem: message.system,
      isMarked: hasOwnMark(message.reactions.cache.values()),
      // Copies, because discord.js patches a live edit into the message.
      message: messageEvent(message, { missed: true }),
      edit: editEvent(message)
    }));
  },
  has: async (messageId) => {
    try {
      await channel.messages.fetch({ message: messageId, force: true });
      return true;
    } catch (error) {
      if (isUnknownMessage(error)) return false;
      throw error;
    }
  }
});

/** Discord's history, for Catch-up. */
const historyPort = (client) => ({
  channels: async (helpId) => {
    const help = await client.channels.fetch(helpId);
    const { threads } = await help.threads.fetchActive();

    return [help, ...threads.values()].map((channel) => historyChannel(client, channel));
  },
  channel: async (id) => {
    try {
      // Forced, because the cache may hold the state from before the disconnect.
      return historyChannel(client, await client.channels.fetch(id, { force: true }));
    } catch (error) {
      if (isUnknownChannel(error)) return null;
      throw error;
    }
  }
});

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

  const catchUp = createCatchUp({ core, history: historyPort(client), post, settings, log });

  // A resume replays missed events, deletes included; a fresh session replays nothing.
  const live = (isFresh) => {
    core.connected({ id: client.user?.id ?? null, at: Date.now(), fetch: fetchImages, fetchThread, fetchMark, fetchSource, roleId, guildId });
    if (!client.user) return;
    if (isFresh) catchUp.freshConnect();
    else catchUp.resumed();
  };
  client.on(Events.ShardReady, () => live(true));
  client.on(Events.ShardResume, () => live(false));
  client.on(Events.ShardReconnecting, () => core.disconnected());
  client.on(Events.ShardDisconnect, () => core.disconnected());

  // No connect of its own: discord.js reports it with the first ShardReady.
  client.once(Events.ClientReady, async () => {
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
      const edit = editEvent(message);
      catchUp.edited(edit);
      await core.handle(edit, post);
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
    await catchUp.settle();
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
