const DiscordUsage = require('../models/DiscordUsage');
const DiscordReply = require('../models/DiscordReply');
const { ceilingPaused, liftCeiling } = require('./ceiling');
const { ANSWER_SCHEMA, answerSystemPrompt, quotePlayer } = require('./persona');
const { isTooShort, splitReply } = require('./text');

/** The admin slash command and its subcommands. */
const COMMAND = 'morphie';

const ANSWER_MAX_TOKENS = 1500;

/**
 * The bot core: a normalized Discord event in, a list of actions out. It holds no Discord or SDK objects.
 *
 * Events:
 * - `{ type: 'message', id, channelId, parentId, authorId, authorIsBot, content, createdAt }`;
 *   `parentId` is the thread's parent channel, or null; `createdAt` is epoch milliseconds
 * - `{ type: 'command', name, subcommand, userId, isAdmin }`
 *
 * Actions:
 * - `{ type: 'reply', channelId, messageId, playerId, parts, mentionUserId }`
 * - `{ type: 'commandReply', content }`
 *
 * @param {Object} deps
 * @param {Function} deps.settings - Returns the current `discord_bot` value
 * @param {Function} deps.writeSettings - Stores a new `discord_bot` value
 * @param {Function} deps.helpPack - Returns the loaded pack, or null before the first sync
 * @param {{ complete: Function }} deps.model - The model adapter
 * @param {Function} deps.alert - Sends an admin alert
 * @param {Function} [deps.now] - Returns the current Date
 * @param {Function} [deps.log] - Receives error lines
 */
const createBotCore = ({ settings, writeSettings, helpPack, model, alert, now = () => new Date(), log = console.error }) => {
  let selfId = null;
  let liveSince = null;

  const inHelp = (event, channelId) => channelId !== null
    && (event.channelId === channelId || event.parentId === channelId);

  const onMessage = async (event) => {
    const config = settings();
    if (!config.enabled || !inHelp(event, config.channelId)) return [];
    if (event.authorIsBot || event.authorId === selfId) return [];
    // While the gateway is down, and anything a resume replays, was missed: never answered late.
    if (liveSince === null || event.createdAt < liveSince) return [];
    if (isTooShort(event.content)) return [];
    const pack = helpPack();
    if (!pack || config.paused) return [];
    const modelId = config.models.answer;
    const price = config.prices[modelId];
    if (!price) return [];
    if (ceilingPaused(now(), config.dailyCeiling, alert)) return [];

    let result;
    try {
      result = await model.complete({
        model: modelId,
        system: answerSystemPrompt(pack),
        messages: [{ role: 'user', content: quotePlayer(event.content) }],
        schema: ANSWER_SCHEMA,
        maxTokens: ANSWER_MAX_TOKENS
      });
    } catch (error) {
      log(`Discord bot: the answer call failed (${error.message}).`);
      return [];
    }
    const at = now();
    DiscordUsage.record({
      createdAt: at.toISOString(), kind: 'answer', model: modelId, playerId: event.authorId, messageId: event.id, tokens: result.usage, price
    });
    ceilingPaused(at, config.dailyCeiling, alert);

    const reply = typeof result.output?.reply === 'string' ? result.output.reply.trim() : '';
    if (!reply) return [];
    const mentionUserId = result.output.handoff === true ? config.userId : null;
    const parts = splitReply(reply, { tail: mentionUserId ? `<@${mentionUserId}>` : '' });

    return [{ type: 'reply', channelId: event.channelId, messageId: event.id, playerId: event.authorId, parts, mentionUserId }];
  };

  const commandReply = (content) => [{ type: 'commandReply', content }];

  const onCommand = (event) => {
    if (event.name !== COMMAND) return [];
    if (!event.isAdmin) return commandReply('Only server admins can pause or resume Morphie.');
    if (event.subcommand !== 'pause' && event.subcommand !== 'resume') return commandReply(`No /morphie ${event.subcommand}.`);
    const paused = event.subcommand === 'pause';
    try {
      writeSettings({ ...settings(), paused });
    } catch (error) {
      return commandReply(`Could not save the setting: ${error.message}`);
    }
    if (paused) return commandReply('Morphie is paused. Run `/morphie resume` to turn answers back on.');

    return commandReply(liftCeiling(now(), event.userId)
      ? "Morphie is answering again. Today's spend ceiling is lifted until 00:00 UTC."
      : 'Morphie is answering again.');
  };

  return {
    /** The gateway is live as of `at`, as the bot account `id`. */
    connected: ({ id, at }) => {
      selfId = id;
      liveSince = at;
    },

    /** The gateway dropped. A resume replays missed events before it reports, so nothing is answered until `connected`. */
    disconnected: () => {
      liveSince = null;
    },

    /**
     * @param {Object} event - A normalized event
     * @returns {Promise<Object[]>} The actions to perform
     */
    handle: async (event) => {
      if (event.type === 'message') return onMessage(event);
      if (event.type === 'command') return onCommand(event);

      return [];
    }
  };
};

/**
 * Perform a core's actions through a Discord port.
 *
 * Every post may ping only the user the action names, and never the player it replies to.
 *
 * @param {Object[]} actions - From `handle`
 * @param {Object} port
 * @param {Function} port.reply - `({ channelId, messageId, content, allowedMentions })` → the posted message id
 * @param {Function} port.send - `({ channelId, content, allowedMentions })` → the posted message id
 * @param {Function} [port.respond] - `({ content })` answers the slash command
 * @param {Object} [options]
 * @param {Function} [options.now] - Returns the current Date
 */
const perform = async (actions, port, { now = () => new Date() } = {}) => {
  for (const action of actions) {
    if (action.type === 'commandReply') {
      await port.respond({ content: action.content });
      continue;
    }
    if (action.type !== 'reply') continue;
    const allowedMentions = { parse: [], users: action.mentionUserId ? [action.mentionUserId] : [], repliedUser: false };
    for (const [index, content] of action.parts.entries()) {
      const posted = index === 0
        ? await port.reply({ channelId: action.channelId, messageId: action.messageId, content, allowedMentions })
        : await port.send({ channelId: action.channelId, content, allowedMentions });
      DiscordReply.record({
        messageId: posted,
        channelId: action.channelId,
        playerMessageId: action.messageId,
        playerId: action.playerId,
        part: index + 1,
        createdAt: now().toISOString()
      });
    }
  }
};

module.exports = { COMMAND, createBotCore, perform };
