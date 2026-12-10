const DiscordUsage = require('../models/DiscordUsage');
const DiscordReply = require('../models/DiscordReply');
const { ceilingPaused, liftCeiling } = require('./ceiling');
const { ANSWER_SCHEMA, answerSystemPrompt, questionContent } = require('./persona');
const { isTooShort, splitReply, stripWikiLinks } = require('./text');
const { GUIDE_HITS, guideIndexOf } = require('./guideSearch');
const { GUIDE_TOOL_ROUNDS, READ_GUIDE_TOOL, createGuideTool, isGuideSection, sectionBlock } = require('./guideTools');

/** The admin slash command and its subcommands. */
const COMMAND = 'morphie';

const ANSWER_MAX_TOKENS = 1500;

/** No query model: guide search runs on keywords. */
const NO_EMBEDDER = Object.freeze({ model: null, embed: async () => null });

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
 * @param {{ model: string, embed: Function }} [deps.embedder] - The query embedder, loaded at start
 * @param {Function} deps.alert - Sends an admin alert
 * @param {Function} [deps.now] - Returns the current Date
 * @param {Function} [deps.log] - Receives error lines
 */
const createBotCore = ({ settings, writeSettings, helpPack, model, embedder = NO_EMBEDDER, alert, now = () => new Date(), log = console.error }) => {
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

    let index;
    let result;
    try {
      index = guideIndexOf(pack);
      // Vectors of another model are not comparable with the query's.
      const embed = async (text) => (embedder.model === index.model ? embedder.embed(text) : null);
      const hits = index.search(event.content, { vector: await embed(event.content), limit: GUIDE_HITS });
      result = await model.complete({
        model: modelId,
        system: answerSystemPrompt(pack),
        messages: [{ role: 'user', content: questionContent(hits.map(sectionBlock).join('\n\n'), event.content) }],
        schema: ANSWER_SCHEMA,
        maxTokens: ANSWER_MAX_TOKENS,
        tools: [READ_GUIDE_TOOL],
        runTool: createGuideTool({ index, embed, held: hits }).run,
        toolRounds: GUIDE_TOOL_ROUNDS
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

    const reply = typeof result.output?.reply === 'string' ? stripWikiLinks(result.output.reply, index.wikiBase).trim() : '';
    const mentionUserId = result.output?.handoff === true ? config.userId : null;
    const [sectionId] = typeof result.output?.sectionId === 'string' ? index.resolve(result.output.sectionId) : [];
    const section = sectionId ? index.get(sectionId) : null;
    // Angle brackets keep Discord from showing an embed for the link.
    const link = isGuideSection(section) ? `<${section.wikiUrl}>` : '';
    if (!reply && !link) return [];
    const tail = [link, mentionUserId ? `<@${mentionUserId}>` : ''].filter(Boolean).join('\n');
    const parts = splitReply(reply, { tail });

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
