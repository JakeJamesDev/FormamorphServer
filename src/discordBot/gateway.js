/**
 * The Discord adapter: the gateway connection, the guild command, and posting. Not unit-tested; the core
 * and `perform` carry the behavior.
 */

const {
  Client, Events, GatewayIntentBits, Partials, PermissionFlagsBits, MessageFlags,
  SlashCommandBuilder, InteractionContextType, MessageReferenceType, RESTJSONErrorCodes
} = require('discord.js');
const DiscordHelpLog = require('../models/DiscordHelpLog');
const { COMMAND, FORGET_COMMAND, perform } = require('./core');

/** The admin command and the member's /forget-me, registered to the bot's one guild. */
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
    .toJSON()
];

const parentOf = (channel) => (channel?.isThread?.() ? channel.parentId : null);

const messageEvent = (message, { missed = false } = {}) => ({
  type: 'message',
  id: message.id,
  channelId: message.channelId,
  parentId: parentOf(message.channel),
  authorId: message.author.id,
  authorIsBot: message.author.bot === true,
  content: message.content ?? '',
  // A forward also carries a reference, but it is not a reply.
  replyTo: message.reference?.type === MessageReferenceType.Default ? message.reference.messageId ?? null : null,
  hasImage: [...(message.attachments?.values() ?? [])].some((file) => file.contentType?.startsWith('image/') === true),
  createdAt: message.createdTimestamp,
  missed
});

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

/** After a fresh connect: log what was missed, and drop logged messages deleted meanwhile (Q45). */
const reconcileMissed = async ({ client, core, channelId, log }) => {
  const channel = await client.channels.fetch(channelId);
  const { threads } = await channel.threads.fetchActive();
  const spans = new Map(DiscordHelpLog.spans().map((span) => [span.channelId, span]));
  const targets = new Map([[channel.id, channel], ...threads]);
  for (const id of spans.keys()) if (!targets.has(id)) targets.set(id, null);

  for (const [id, known] of targets) {
    const span = spans.get(id) ?? null;
    let each = known;
    try {
      each ??= await client.channels.fetch(id);
    } catch (error) {
      // A deleted thread took its messages with it.
      if (error.code === RESTJSONErrorCodes.UnknownChannel) {
        await core.handle({ type: 'reconcile', channelId: id, seenIds: [], from: null, until: new Date().toISOString() });
      } else {
        log(`Discord bot: could not read ${id} after reconnecting (${error.message}).`);
      }
      continue;
    }
    // A channel with nothing logged yet is skipped; a new thread is read from its start.
    if (span === null && !each.isThread()) continue;
    const read = await readBack(each, span?.oldest ?? null);
    if (read.capped) log(`Discord bot: read ${RECONCILE_PAGES} pages of ${id} after reconnecting; deletions before ${read.from} stay.`);
    for (const message of [...read.messages].reverse()) {
      // Older messages were posted while the bot was disabled, and are not logged.
      const isNew = span === null || message.createdTimestamp > Date.parse(span.newest);
      if (!message.system && isNew && !DiscordHelpLog.get(message.id)) await core.handle(messageEvent(message, { missed: true }));
    }
    if (span) {
      await core.handle({ type: 'reconcile', channelId: id, seenIds: read.messages.map((message) => message.id), from: read.from, until: read.until });
    }
  }
  log(`Discord bot: read #help history after a fresh connect (${targets.size} channels and threads).`);
};

const postingPort = (channel) => ({
  reply: async ({ messageId, content, allowedMentions }) => (await channel.send({
    content,
    allowedMentions,
    reply: { messageReference: messageId, failIfNotExists: false },
    flags: MessageFlags.SuppressEmbeds
  })).id,
  send: async ({ content, allowedMentions }) => (await channel.send({ content, allowedMentions, flags: MessageFlags.SuppressEmbeds })).id,
  react: async ({ messageId, emoji }) => {
    await channel.messages.react(messageId, emoji);
  }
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

  // A resume replays missed events, deletes included; a fresh session replays nothing, so it reconciles.
  let reading = null;
  let readingFresh = false;
  let freshWaiting = false;
  const live = (fresh) => {
    core.connected({ id: client.user?.id ?? null, at: Date.now() });
    const { channelId } = settings();
    if (!channelId || !client.user) return;
    if (reading) {
      // ClientReady follows the first ShardReady while its read runs.
      freshWaiting ||= fresh && !readingFresh;
      return;
    }
    readingFresh = fresh;
    reading = (fresh ? reconcileMissed : logMissed)({ client, core, channelId, log })
      .catch((error) => log(`Discord bot: could not read missed history (${error.message}).`))
      .finally(() => {
        reading = null;
        if (freshWaiting) {
          freshWaiting = false;
          live(true);
        }
      });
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
      log('Discord bot: no channelId set, so the /morphie command is not registered.');
      return;
    }
    try {
      const channel = await client.channels.fetch(channelId);
      await channel.guild.commands.set(commandData());
      log(`Discord bot: /${COMMAND} and /${FORGET_COMMAND} registered to ${channel.guild.name}.`);
    } catch (error) {
      log(`Discord bot: could not register the commands (${error.message}).`);
    }
  });

  client.on(Events.MessageCreate, async (message) => {
    if (message.system) return;
    try {
      const actions = await core.handle(messageEvent(message));
      await perform(actions, postingPort(message.channel), { botId: client.user.id });
    } catch (error) {
      log(`Discord bot: a message failed (${error.message}).`);
    }
  });

  client.on(Events.MessageUpdate, async (_old, message) => {
    if (message.system || message.content === null) return;
    try {
      await core.handle({ type: 'edit', id: message.id, content: message.content });
    } catch (error) {
      log(`Discord bot: an edit failed (${error.message}).`);
    }
  });

  const deleted = async (ids) => {
    try {
      await core.handle({ type: 'delete', ids });
    } catch (error) {
      log(`Discord bot: a delete failed (${error.message}).`);
    }
  };
  client.on(Events.MessageDelete, (message) => deleted([message.id]));
  client.on(Events.MessageBulkDelete, (messages) => deleted([...messages.keys()]));

  // Partials carry the message id, the emoji and the user id, so reactions on replies out of the cache count too.
  const reacted = async (event) => {
    try {
      await core.handle(event);
    } catch (error) {
      log(`Discord bot: a reaction failed (${error.message}).`);
    }
  };
  const reactionEvent = (reaction, user, added) => ({
    type: 'reaction', messageId: reaction.message.id, userId: user.id, userIsBot: user.bot === true, emoji: reaction.emoji.name, added
  });
  client.on(Events.MessageReactionAdd, (reaction, user) => reacted(reactionEvent(reaction, user, true)));
  client.on(Events.MessageReactionRemove, (reaction, user) => reacted(reactionEvent(reaction, user, false)));
  client.on(Events.MessageReactionRemoveAll, (message) => reacted({ type: 'reactionClear', messageId: message.id, emoji: null }));
  client.on(Events.MessageReactionRemoveEmoji, (reaction) => reacted({
    type: 'reactionClear', messageId: reaction.message.id, emoji: reaction.emoji.name
  }));

  client.on(Events.InteractionCreate, async (interaction) => {
    if (!interaction.isChatInputCommand() || ![COMMAND, FORGET_COMMAND].includes(interaction.commandName)) return;
    try {
      const actions = await core.handle({
        type: 'command',
        name: interaction.commandName,
        subcommand: interaction.options.getSubcommand(false),
        userId: interaction.user.id,
        isAdmin: interaction.inGuild() && interaction.memberPermissions?.has(PermissionFlagsBits.Administrator) === true
      });
      await perform(actions, {
        respond: ({ content }) => interaction.reply({ content, flags: MessageFlags.Ephemeral })
      });
    } catch (error) {
      log(`Discord bot: /${interaction.commandName} failed (${error.message}).`);
    }
  });

  client.on(Events.Error, (error) => log(`Discord bot: gateway error (${error.message}).`));

  await client.login(token);

  return () => client.destroy();
};

module.exports = { startGateway };
