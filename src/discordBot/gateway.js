/**
 * The Discord adapter: the gateway connection, the guild command, and posting. Not unit-tested; the core
 * and `perform` carry the behavior.
 */

const {
  Client, Events, GatewayIntentBits, Partials, PermissionFlagsBits, MessageFlags,
  SlashCommandBuilder, InteractionContextType
} = require('discord.js');
const { COMMAND, perform } = require('./core');

/** The admin command, registered to the bot's one guild. */
const commandData = () => new SlashCommandBuilder()
  .setName(COMMAND)
  .setDescription('Pause or resume Morphie in #help')
  .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((sub) => sub.setName('pause').setDescription('Stop answering in #help until resumed'))
  .addSubcommand((sub) => sub.setName('resume').setDescription('Answer in #help again, and lift a ceiling pause for today'))
  .toJSON();

const messageEvent = (message) => ({
  type: 'message',
  id: message.id,
  channelId: message.channelId,
  parentId: message.channel?.isThread?.() ? message.channel.parentId : null,
  authorId: message.author.id,
  authorIsBot: message.author.bot === true,
  content: message.content ?? '',
  hasImage: [...(message.attachments?.values() ?? [])].some((file) => file.contentType?.startsWith('image/') === true),
  createdAt: message.createdTimestamp
});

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
    partials: [Partials.Message, Partials.Channel, Partials.Reaction],
    allowedMentions: { parse: [], repliedUser: false }
  });

  // A close sends ShardReconnecting before a resume replays what was missed; the core goes live again after.
  const live = () => core.connected({ id: client.user?.id ?? null, at: Date.now() });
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
      await channel.guild.commands.set([commandData()]);
      log(`Discord bot: /${COMMAND} registered to ${channel.guild.name}.`);
    } catch (error) {
      log(`Discord bot: could not register /${COMMAND} (${error.message}).`);
    }
  });

  client.on(Events.MessageCreate, async (message) => {
    try {
      const actions = await core.handle(messageEvent(message));
      await perform(actions, postingPort(message.channel));
    } catch (error) {
      log(`Discord bot: a message failed (${error.message}).`);
    }
  });

  client.on(Events.InteractionCreate, async (interaction) => {
    if (!interaction.isChatInputCommand() || interaction.commandName !== COMMAND) return;
    try {
      const actions = await core.handle({
        type: 'command',
        name: interaction.commandName,
        subcommand: interaction.options.getSubcommand(),
        userId: interaction.user.id,
        isAdmin: interaction.inGuild() && interaction.memberPermissions?.has(PermissionFlagsBits.Administrator) === true
      });
      await perform(actions, {
        respond: ({ content }) => interaction.reply({ content, flags: MessageFlags.Ephemeral })
      });
    } catch (error) {
      log(`Discord bot: /${COMMAND} failed (${error.message}).`);
    }
  });

  client.on(Events.Error, (error) => log(`Discord bot: gateway error (${error.message}).`));

  await client.login(token);

  return () => client.destroy();
};

module.exports = { startGateway };
