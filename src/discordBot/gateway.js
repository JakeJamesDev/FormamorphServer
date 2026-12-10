/**
 * The Discord adapter: the gateway connection, the guild command, and posting. Not unit-tested; the core
 * and `perform` carry the behavior.
 */

const {
  Client, Events, GatewayIntentBits, Partials, PermissionFlagsBits, MessageFlags,
  SlashCommandBuilder, InteractionContextType, MessageReferenceType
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

  // A close sends ShardReconnecting before a resume replays what was missed; the core goes live again after.
  let reading = null;
  const live = () => {
    core.connected({ id: client.user?.id ?? null, at: Date.now() });
    const { channelId } = settings();
    if (reading || !channelId || !client.user) return;
    reading = logMissed({ client, core, channelId, log })
      .catch((error) => log(`Discord bot: could not read missed history (${error.message}).`))
      .finally(() => { reading = null; });
  };
  client.on(Events.ShardReady, live);
  client.on(Events.ShardResume, live);
  client.on(Events.ShardReconnecting, () => core.disconnected());
  client.on(Events.ShardDisconnect, () => core.disconnected());

  client.once(Events.ClientReady, async () => {
    live();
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
