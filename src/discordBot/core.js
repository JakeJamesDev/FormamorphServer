const DiscordUsage = require('../models/DiscordUsage');
const DiscordReply = require('../models/DiscordReply');
const DiscordHelpLog = require('../models/DiscordHelpLog');
const DiscordNote = require('../models/DiscordNote');
const DiscordReaction = require('../models/DiscordReaction');
const DiscordBotData = require('../models/DiscordBotData');
const DiscordPair = require('../models/DiscordPair');
const DiscordThread = require('../models/DiscordThread');
const { conversationOf } = require('./conversations');
const DiscordLimit = require('../models/DiscordLimit');
const { MODEL_ROLES } = require('../config/discordBot');
const { ceilingPaused, liftCeiling } = require('./ceiling');
const { LIMIT_EMOJI, overLimit } = require('./limits');
const { hasReadings, isEmptyRow, keptReadings, readImages, withTranscription } = require('./images');
const {
  ANSWER_SCHEMA, CHECK_FLAGS, CHECK_SCHEMA, CHECK_SYSTEM, FIXED_REPLIES, answerSystemPrompt, checkContent, questionContent
} = require('./persona');
const { isTooShort, readMoreLine, splitReply, stripWikiLinks, threadName } = require('./text');
const { GUIDE_HITS, guideIndexOf } = require('./guideSearch');
const { GUIDE_TOOL_ROUNDS, READ_GUIDE_TOOL, createGuideTool, isGuideSection, sectionBlock } = require('./guideTools');
const {
  FEEDBACK_EMOJI, SEARCH_PAST_ANSWERS, SEARCH_PAST_ANSWERS_TOOL, createPastAnswers, createPastTool
} = require('./pastAnswers');
const { createNoteKeeper } = require('./notes');

/** The admin slash command and its subcommands. */
const COMMAND = 'morphie';
/** The command any member runs to delete what the bot stores about them (Q31). */
const FORGET_COMMAND = 'forget-me';

const ANSWER_MAX_TOKENS = 1500;
const CHECK_MAX_TOKENS = 200;

/** A thread archives after 3 quiet days (Q13). */
const AUTO_ARCHIVE_MINUTES = 4320;

/** What the answer model may read of a conversation: the bot's posts, and player messages a check found clean. */
const isScreenedClean = ({ role, screen }) => role !== 'player' || screen === 'clean';

/** The ids of a message or edit's first 4 images, and how many images it has. */
const attachedOf = (event) => ({
  ids: (event.images ?? []).map(({ id }) => id),
  total: (event.images?.length ?? 0) + (event.moreImages ?? 0)
});

/** No query model: guide search runs on keywords. */
const NO_EMBEDDER = Object.freeze({ model: null, embed: async () => null });

/**
 * The bot core: a normalized Discord event in, a list of actions out. It holds no Discord or SDK objects.
 *
 * Events:
 * - `{ type: 'message', id, channelId, parentId, authorId, authorIsBot, content, replyTo, images, moreImages, createdAt, missed }`;
 *   `parentId` is the thread's parent channel, or null; `replyTo` is the message it is a Discord reply to, or
 *   null; `images` is the first 4 readable images, `{ url, contentType }` each, and `moreImages` counts the
 *   readable ones beyond them; `createdAt` is epoch milliseconds; `missed` marks a message read from history
 *   after a reconnect, which is logged and never answered
 * - `{ type: 'edit', id, content, images, moreImages }`
 * - `{ type: 'delete', ids }`
 * - `{ type: 'reconcile', channelId, seenIds, from, until }`: a history read after a fresh connect saw `seenIds`
 *   in a channel or thread from `from` (ISO, inclusive; null from its first row) to `until` (ISO, exclusive), so
 *   every other logged message of that span was deleted
 * - `{ type: 'thread', id, parentId, creatorId, starter, name, archived }`: a thread was created, changed, or read
 *   from Discord; `starter` is the message it was started on, `{ authorId, isBot }`, or null for none
 * - `{ type: 'threadDelete', id }`
 * - `{ type: 'reaction', messageId, userId, userIsBot, emoji, added }`
 * - `{ type: 'reactionClear', messageId, emoji }`; `emoji` null clears every reaction
 * - `{ type: 'command', name, subcommand, userId, isAdmin }`
 *
 * Actions:
 * - `{ type: 'openThread', channelId, messageId, playerId, name }`: before the reply that goes in it
 * - `{ type: 'reply', channelId, messageId, threadId, playerId, parts, mentionUserId }`; `channelId` is where the
 *   message is, and `threadId` the thread that gets the reply to a channel message, or null
 * - `{ type: 'react', channelId, messageId, emoji }`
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
 * @param {Function} [deps.schedule] - `(fn, ms)` → a handle, for the note timers
 * @param {Function} [deps.cancel] - Clears a handle
 */
const createBotCore = ({
  settings, writeSettings, helpPack, model, embedder = NO_EMBEDDER, alert, now = () => new Date(), log = console.error, schedule, cancel
}) => {
  let selfId = null;
  let liveSince = null;
  let fetchImages = null;
  let fetchThread = null;
  const past = createPastAnswers({ embedder });
  const notes = createNoteKeeper({ settings, model, alert, now, log, schedule, cancel });

  const inHelp = (event, channelId) => channelId !== null
    && (event.channelId === channelId || event.parentId === channelId);

  const replyAction = (event, reply, { link = '', mentionUserId = null } = {}) => {
    const tail = [link, mentionUserId ? `<@${mentionUserId}>` : ''].filter(Boolean).join('\n');

    return [{
      type: 'reply', channelId: event.channelId, messageId: event.id, threadId: null, playerId: event.authorId,
      parts: splitReply(reply, { tail }), mentionUserId
    }];
  };

  const record = (event, kind, modelId, result, price) => DiscordUsage.record({
    createdAt: now().toISOString(), kind, model: modelId, playerId: event.authorId, messageId: event.id, tokens: result.usage, price
  });

  /** The message as the log holds it now: an edit before the reply is read, and a deleted message is null. */
  const storedText = (event) => DiscordHelpLog.get(event.id)?.content ?? null;

  /** The check's verdict on `text` and its image readings, or null when it has none; the message keeps it as its screen. */
  const check = async (event, text, config, { hits, pastHits }, earlier, transcription = null) => {
    const verdict = await callCheck(event, config, checkContent(hits, text, earlier, pastHits, transcription));
    DiscordHelpLog.setScreen(event.id, text, verdict ? (verdict.explicit ? 'explicit' : 'clean') : 'failed', transcription);

    return verdict;
  };

  /** One check call, recorded; null when the call failed or its output is not a verdict. */
  const callCheck = async (event, config, content) => {
    const modelId = config.models.check;
    let result;
    try {
      result = await model.complete({
        model: modelId,
        system: CHECK_SYSTEM,
        messages: [{ role: 'user', content }],
        schema: CHECK_SCHEMA,
        maxTokens: CHECK_MAX_TOKENS,
        // Default thinking spends the whole cap before the verdict.
        thinking: { type: 'disabled' }
      });
    } catch (error) {
      log(`Discord bot: the check call failed (${error.message}).`);
      return null;
    }
    record(event, 'check', modelId, result, config.prices[modelId]);
    const verdict = result.output;
    if (!verdict || CHECK_FLAGS.some((field) => typeof verdict[field] !== 'boolean')) {
      log('Discord bot: the check returned no verdict.');
      return null;
    }

    return verdict;
  };

  /** The answer to the text the check passed, never to a later edit of it. */
  const answer = async (event, text, config, pack, { index, embed, hits, pastHits }, earlier, transcription) => {
    if (storedText(event) === null) return { actions: [] };
    const modelId = config.models.answer;
    let result;
    try {
      result = await model.complete({
        model: modelId,
        system: answerSystemPrompt(pack),
        messages: [{
          role: 'user',
          // Only a player message the check read as clean reaches this model (Q45).
          content: questionContent(hits.map(sectionBlock).join('\n\n'), text, earlier.filter(isScreenedClean), {
            past: pastHits, note: DiscordNote.get(event.authorId)?.note ?? null, transcription
          })
        }],
        schema: ANSWER_SCHEMA,
        maxTokens: ANSWER_MAX_TOKENS,
        tools: [READ_GUIDE_TOOL, SEARCH_PAST_ANSWERS_TOOL],
        runTool: toolsFor({ index, embed, hits, pastHits }),
        toolRounds: GUIDE_TOOL_ROUNDS
      });
    } catch (error) {
      log(`Discord bot: the answer call failed (${error.message}).`);
      return { actions: [] };
    }
    record(event, 'answer', modelId, result, config.prices[modelId]);
    ceilingPaused(now(), config.dailyCeiling, alert);

    const reply = typeof result.output?.reply === 'string' ? stripWikiLinks(result.output.reply, index.wikiBase).trim() : '';
    const handoff = result.output?.handoff === true;
    const [sectionId] = typeof result.output?.sectionId === 'string' ? index.resolve(result.output.sectionId) : [];
    const section = sectionId ? index.get(sectionId) : null;
    const link = isGuideSection(section) ? readMoreLine(section) : '';
    if (!reply && !link) return handoff ? callUser(event, 'handoff', config.userId) : { actions: [] };

    return {
      kind: handoff ? 'handoff' : 'answer',
      actions: replyAction(event, reply, { link, mentionUserId: handoff ? config.userId : null })
    };
  };

  /** A fixed one-line reply that ends with the user's mention. */
  const callUser = (event, kind, userId) => ({
    kind,
    actions: [{
      type: 'reply', channelId: event.channelId, messageId: event.id, threadId: null, playerId: event.authorId,
      parts: [`${FIXED_REPLIES[kind]} <@${userId}>`], mentionUserId: userId
    }]
  });

  /** One answer's tools: each call goes to the tool it names. */
  const toolsFor = ({ index, embed, hits, pastHits }) => {
    const guide = createGuideTool({ index, embed, held: hits });
    const pastTool = createPastTool({ past, embed: (text) => embedder.embed(text), held: pastHits });

    return (name, input) => (name === SEARCH_PAST_ANSWERS ? pastTool.run(name, input) : guide.run(name, input));
  };

  /** The guide index, the query embedder, and the top guide hits and past answers for a message and the player's earlier messages. */
  const search = async (event, pack, earlier, transcription) => {
    const index = guideIndexOf(pack);
    // Vectors of another model are not comparable with the query's.
    const sameModel = embedder.model === index.model;
    const embed = async (text) => (sameModel ? embedder.embed(text) : null);
    const query = [
      ...earlier.filter(({ role }) => role === 'player').map((row) => withTranscription(row.content, row.transcription)),
      withTranscription(event.content, transcription)
    ].join('\n');
    // Past answers carry the embedder's own vectors, so the query is embedded whatever the pack's model.
    const vector = await Promise.resolve().then(() => embedder.embed(query)).catch((error) => {
      log(`Discord bot: a query embed failed (${error.message}).`);
      return null;
    });

    return {
      index,
      embed,
      hits: index.search(query, { vector: sameModel ? vector : null, limit: GUIDE_HITS }),
      pastHits: past.search(vector)
    };
  };

  /** Whether a check or an image read may call the model now: enabled, not paused, priced, and under the ceiling. */
  const mayRead = (config) => config.enabled && !config.paused && Boolean(config.prices[config.models.check])
    && !ceilingPaused(now(), config.dailyCeiling, alert);

  /**
   * A pair-time image read of one logged message (Q10, Q11): its images from `given`, or fetched from Discord for
   * fresh links. A gated read, a failed fetch, or a first read that fails leaves the read owed to the hourly
   * recheck; a read that calls the model on the recheck is its last. Resolves to whether it stored a transcription.
   *
   * @param {string} messageId
   * @param {Object} [options]
   * @param {{ images: Object[], moreImages: number }} [options.given] - The message's images as it arrived
   * @param {boolean} [options.retry] - The hourly recheck's read
   */
  const pairRead = async (messageId, { given, retry = false } = {}) => {
    const row = DiscordHelpLog.get(messageId);
    if (!row || row.transcription !== null) {
      if (row) DiscordHelpLog.setImageReadOwed(messageId, false);
      return false;
    }
    const config = settings();
    if (!mayRead(config)) {
      DiscordHelpLog.setImageReadOwed(messageId, true);
      return false;
    }
    let found = given;
    if (!found) {
      try {
        if (!fetchImages) throw new Error('no Discord connection');
        found = await fetchImages({ channelId: row.channelId, messageId });
      } catch (error) {
        log(`Discord bot: could not fetch a message to read its images (${error.message}).`);
        DiscordHelpLog.setImageReadOwed(messageId, true);
        return false;
      }
    }
    // Nothing to read: Discord will never return it, it left the log, or no images are left.
    if (!found || found.images.length === 0 || !DiscordHelpLog.get(messageId)) {
      DiscordHelpLog.setImageReadOwed(messageId, false);
      return false;
    }
    const modelId = config.models.check;
    const read = await readImages({
      model, modelId, images: found.images, moreImages: found.moreImages ?? 0, log,
      record: (result) => record({ id: messageId, authorId: row.authorId }, 'check', modelId, result, config.prices[modelId])
    });
    ceilingPaused(now(), config.dailyCeiling, alert);
    DiscordHelpLog.setImageReadOwed(messageId, read.status === 'failed' && !retry);
    // The operator's explicit images are left unread; a player's mark the message, so it leaves its pair (Q45).
    if (read.status === 'explicit' && row.authorId !== config.userId) DiscordHelpLog.markExplicit(messageId);
    if (read.status !== 'read') return false;
    DiscordHelpLog.setPairTranscription(messageId, read.transcription);

    return DiscordHelpLog.get(messageId)?.transcription !== null;
  };

  /** The reads the hourly recheck owes, oldest first, each once; a gated run leaves the rest owed. */
  const readOwed = async () => {
    for (const messageId of DiscordHelpLog.owedImageReads()) {
      if (!mayRead(settings())) return;
      // A message that left every pair owes nothing.
      if (DiscordPair.holding(messageId).length === 0) {
        DiscordHelpLog.setImageReadOwed(messageId, false);
        continue;
      }
      if (await pairRead(messageId, { retry: true })) await past.reembed(messageId);
    }
  };

  let screening = null;
  let screenAgain = false;
  let readsWanted = false;

  /**
   * Check each question a user pair holds before the pair is searchable (Q45). An explicit one leaves its
   * pair; one the check cannot read now waits for the next run.
   */
  const screenQuestions = async () => {
    for (const question of DiscordPair.unscreenedQuestions()) {
      if (question.screen !== 'explicit') {
        const config = settings();
        if (!mayRead(config)) return;
        const row = DiscordHelpLog.get(question.messageId);
        // A question that holds nothing reaches no model, and its pair counts it as none.
        if (!row || isEmptyRow(row)) continue;
        // A recheck reads the stored transcription, never the images (Q3).
        await check({ id: question.messageId, authorId: question.authorId }, row.content, config, { hits: [], pastHits: [] }, [], row.transcription);
        ceilingPaused(now(), config.dailyCeiling, alert);
      }
      if (DiscordHelpLog.get(question.messageId)?.screen === 'explicit') DiscordPair.dropQuestions([question.messageId]);
    }
  };

  /** One run at a time; a call during a run gets one more run after it. Only the hourly recheck reads what is owed. */
  const screenPastAnswers = ({ owedReads = false } = {}) => {
    readsWanted ||= owedReads;
    if (screening) {
      screenAgain = true;
      return screening;
    }
    screening = (async () => {
      do {
        screenAgain = false;
        if (readsWanted) {
          readsWanted = false;
          await readOwed();
        }
        await screenQuestions();
      } while (screenAgain);
    })().finally(() => { screening = null; });

    return screening;
  };

  /** The images each running read's message has now, by message id: an edit during the read updates them. */
  const reading = new Map();

  /**
   * The image read of a message (Q2, Q6, Q7): its transcription, stored whatever the text is now; `explicit`; or
   * null when it has no images, the read failed, or an edit removed the images during the read.
   */
  const readOf = async (event, config) => {
    const images = event.images ?? [];
    if (images.length === 0) return null;
    const modelId = config.models.check;
    reading.set(event.id, attachedOf(event));
    let read;
    let attached;
    try {
      read = await readImages({
        model, modelId, images, moreImages: event.moreImages ?? 0, log,
        record: (result) => record(event, 'check', modelId, result, config.prices[modelId])
      });
    } finally {
      attached = reading.get(event.id);
      reading.delete(event.id);
    }
    // Images an edit removed during the read are not judged.
    if (read.status === 'explicit') return DiscordHelpLog.markExplicit(event.id) ? 'explicit' : null;
    if (read.status !== 'read') return null;
    DiscordHelpLog.setTranscription(event.id, keptReadings(read.transcription, attached));
    const stored = DiscordHelpLog.get(event.id)?.transcription;

    return hasReadings(stored) ? stored : null;
  };

  /**
   * The transcription to check after an edit changed the stored one, or `transcription` itself when it did not.
   * Null when no reading is left.
   */
  const afterEdit = (transcription, stored) => {
    if (!hasReadings(transcription) || JSON.stringify(stored?.images ?? []) === JSON.stringify(transcription.images)) return transcription;
    return hasReadings(stored) ? stored : null;
  };

  /** Read the images, search, check, then route: the answer model sees only a support question that passes every flag. */
  const route = async (event, config, pack, earlier, { textPasses }) => {
    const outcome = await readOf(event, config);
    if (ceilingPaused(now(), config.dailyCeiling, alert)) return { actions: [] };
    if (outcome === 'explicit') return callUser(event, 'decline', config.userId);
    // A failed read leaves the typed text, when it is a question alone (Q13).
    if (outcome === null && !textPasses) return { actions: [] };

    let found;
    try {
      found = await search(event, pack, earlier, outcome);
    } catch (error) {
      log(`Discord bot: the guide search failed (${error.message}).`);
      return { actions: [] };
    }

    const current = DiscordHelpLog.get(event.id);
    if (!current) return { actions: [] };
    let text = current.content;
    // An edit that removed images before the check leaves their readings out.
    let transcription = afterEdit(outcome, current.transcription);
    // With every image gone, the message is checked on its text, when that is a question alone.
    if (!transcription && isTooShort(text)) return { actions: [] };
    let verdict = await check(event, text, config, found, earlier, transcription);
    // An edit during the check gets one check of its own; a later edit is not read (Q46).
    const edited = DiscordHelpLog.get(event.id);
    const kept = edited ? afterEdit(transcription, edited.transcription) : transcription;
    if (verdict && edited && (edited.content !== text || kept !== transcription) && !ceilingPaused(now(), config.dailyCeiling, alert)) {
      text = edited.content;
      transcription = kept;
      if (!transcription && isTooShort(text)) return { actions: [] };
      verdict = await check(event, text, config, found, earlier, transcription);
    }
    // Before the verdict test, so a check that reaches the ceiling alerts even when its output is unusable.
    if (ceilingPaused(now(), config.dailyCeiling, alert) || !verdict) return { actions: [] };
    if (verdict.explicit) return callUser(event, 'decline', config.userId);
    if (!verdict.isSupportQuestion) return { actions: [] };
    const routed = verdict.needsHuman || !verdict.answerable
      ? callUser(event, 'handoff', config.userId)
      : await answer(event, text, config, pack, found, earlier, transcription);

    return { ...routed, title: verdict.title };
  };

  /** The routed actions where they go: a channel message's post goes in its thread, opened first when it has none (Q1). */
  const placed = (event, joinedId, { actions, title }) => {
    if (event.parentId !== null || actions.length === 0) return actions;
    // A thread deleted while the models ran is no place for the post.
    const threadId = joinedId !== null && DiscordThread.get(joinedId) ? joinedId : event.id;
    const inThread = actions.map((action) => ({ ...action, threadId }));
    if (DiscordThread.get(threadId)) return inThread;

    return [
      { type: 'openThread', channelId: event.channelId, messageId: event.id, playerId: event.authorId, name: threadName(title) },
      ...inThread
    ];
  };

  /**
   * The player a thread belongs to, or null: the author of the message it was started on, or its creator. On a
   * post of the bot's, the player that post was for; on another bot's message, the creator. Never the user.
   */
  const askerOf = ({ id, creatorId, starter }, userId) => {
    const own = starter?.authorId === selfId ? DiscordReply.get(id)?.playerId : undefined;
    const asker = own ?? (starter && !starter.isBot ? starter.authorId : creatorId);

    return asker === userId || asker === selfId ? null : asker;
  };

  const onThread = (event) => {
    const config = settings();
    if (event.parentId === null || event.parentId !== config.channelId) return [];
    // While disabled, only a thread stored before changes.
    if (!config.enabled && !DiscordThread.get(event.id)) return [];
    DiscordThread.save({
      threadId: event.id, askerId: askerOf(event, config.userId), title: event.name, archived: event.archived, createdAt: now().toISOString()
    });

    return [];
  };

  /** The stored thread a message is in, learned from Discord when no event told of it. */
  const threadOf = async ({ channelId }) => {
    const known = DiscordThread.get(channelId);
    if (known || !fetchThread) return known;
    try {
      onThread(await fetchThread(channelId));
    } catch (error) {
      log(`Discord bot: could not read a thread (${error.message}).`);
    }

    return DiscordThread.get(channelId);
  };

  /** The thread a channel message belongs to because it came before the bot's first post there, kept on its log row. */
  const joinThread = (event) => {
    const threadId = event.parentId === null ? DiscordThread.openAt(event.authorId, event.id) : null;
    if (threadId !== null) DiscordHelpLog.setThread(event.id, threadId);

    return threadId;
  };

  const turns = new Map();

  /** Run a player's messages one at a time, in the order they came. */
  const inTurn = (playerId, run) => {
    const turn = (turns.get(playerId) ?? Promise.resolve()).then(run);
    const ended = turn.catch(() => {}).then(() => {
      if (turns.get(playerId) === ended) turns.delete(playerId);
    });
    turns.set(playerId, ended);

    return turn;
  };

  /** Messages that wait for their player's turn, by id: an edit meanwhile updates them. */
  const waiting = new Map();

  const onMessage = async (event, post) => {
    const config = settings();
    if (!config.enabled || !inHelp(event, config.channelId)) return [];
    if (event.authorIsBot || event.authorId === selfId) return [];
    // While the gateway is down, and anything a resume replays, was missed: never answered late.
    const missed = event.missed === true || liveSince === null || event.createdAt < liveSince;
    // Logged when it was posted, and erased since.
    const lastForget = missed ? DiscordBotData.lastForget() : null;
    if (lastForget !== null && event.createdAt <= Date.parse(lastForget)) return [];
    DiscordHelpLog.record({
      messageId: event.id,
      channelId: event.channelId,
      authorId: event.authorId,
      content: event.content,
      replyTo: event.replyTo,
      createdAt: new Date(event.createdAt).toISOString()
    });
    if (event.authorId === config.userId) {
      try {
        const read = new Set();
        const readOnce = async (messageId, given) => {
          if (read.has(messageId)) return;
          read.add(messageId);
          await pairRead(messageId, { given });
        };
        await past.pairUser(event.id, {
          userId: config.userId,
          selfId,
          // The reply's own links are fresh; the question's are fetched.
          beforePair: async (questionId, answerId) => {
            await readOnce(questionId);
            await readOnce(answerId, { images: event.images ?? [], moreImages: event.moreImages ?? 0 });
          }
        });
        await screenPastAnswers();
      } catch (error) {
        log(`Discord bot: a past answer was not stored (${error.message}).`);
      }
      // The user's messages hold conversations and teach; the bot never answers them.
      return [];
    }
    if (missed) {
      // The player's message before it may still be on its way to a thread.
      return inTurn(event.authorId, async () => {
        joinThread(event);
        return [];
      });
    }
    waiting.set(event.id, event);

    return inTurn(event.authorId, async () => {
      const thread = event.parentId === null ? null : await threadOf(event);
      const latest = waiting.get(event.id);
      waiting.delete(event.id);
      const actions = await answerMessage(latest, thread);
      await post(actions);

      return actions;
    });
  };

  /** Answer one player message, in its turn. `thread` is the stored thread it is in, if any. */
  const answerMessage = async (event, thread) => {
    const config = settings();
    // Switched off, or the message deleted, while it waited.
    if (!config.enabled || !DiscordHelpLog.get(event.id)) return [];
    if (event.parentId !== null && !thread?.askerId) return [];
    const joinedId = joinThread(event);
    // A readable image passes the short-message bar (Q2).
    const textPasses = !isTooShort(event.content);
    if (!textPasses && !(event.images?.length > 0)) return [];
    const conversation = conversationOf(event, config.userId, thread?.askerId === event.authorId ? thread.threadId : joinedId);
    if (conversation?.held) return [];
    const pack = helpPack();
    if (!pack || config.paused) return [];
    const at = now();
    if (ceilingPaused(at, config.dailyCeiling, alert)) return [];

    const slot = { playerId: event.authorId, messageId: event.id, createdAt: at.toISOString() };
    const window = overLimit(event.authorId, at, config.limits);
    if (window) {
      return DiscordLimit.spendReaction({ ...slot, window })
        ? [{ type: 'react', channelId: event.channelId, messageId: event.id, emoji: LIMIT_EMOJI }]
        : [];
    }
    if (MODEL_ROLES.some((role) => !config.prices[config.models[role]])) return [];

    // Held before the model calls, so a burst of messages cannot pass the limit together.
    const slotId = DiscordLimit.claim({ ...slot, kind: 'answer' });
    let routed = { actions: [] };
    try {
      routed = await route(event, config, pack, conversation?.earlier ?? [], { textPasses });
      // Deleted while the models ran.
      if (!DiscordHelpLog.get(event.id)) routed = { actions: [] };
    } finally {
      if (routed.actions.length === 0) DiscordLimit.release(slotId);
      else DiscordLimit.settle(slotId, routed.kind);
    }
    if (routed.actions.length > 0) notes.touch(event.authorId);

    return placed(event, joinedId, routed);
  };

  const commandReply = (content) => [{ type: 'commandReply', content }];

  /** 👍 and 👎 on the bot's posts. A reaction taken off is always dropped; one added is stored while enabled. */
  const onReaction = async (event) => {
    const config = settings();
    if (event.emoji !== null && !FEEDBACK_EMOJI.includes(event.emoji)) return [];
    if (!DiscordReply.get(event.messageId)) return [];
    if (event.type === 'reactionClear') {
      DiscordReaction.remove({ messageId: event.messageId, emoji: event.emoji });
    } else if (event.added) {
      if (!config.enabled || event.userIsBot || event.userId === selfId) return [];
      DiscordReaction.add({ messageId: event.messageId, userId: event.userId, emoji: event.emoji, createdAt: now().toISOString() });
    } else {
      DiscordReaction.remove({ messageId: event.messageId, userId: event.userId, emoji: event.emoji });
    }
    await past.refreshBotPair(event.messageId, config.userId);

    return [];
  };

  /** `/forget-me`: every row about the member who runs it (Q31, Q43, Q44). */
  const forgetMe = (event) => {
    const { userId } = settings();
    if (event.userId === userId) return commandReply("Your #help replies are the operator's, so they stay.");
    notes.forget(event.userId);
    try {
      DiscordBotData.forgetPlayer(event.userId, userId, now().toISOString());
    } catch (error) {
      log(`Discord bot: /${FORGET_COMMAND} failed (${error.message}).`);
      return commandReply('Something went wrong, and nothing was deleted. Please try again later.');
    }

    return commandReply([
      'Done. I deleted my note about you, your #help messages in my log, my replies to you and their reactions, and your reply counts.',
      'The records of what each reply cost stay, with nothing that links them to you.',
      "I also removed your messages from past answers. The operator's replies stay, without your messages."
    ].join(' '));
  };

  const onCommand = (event) => {
    if (event.name === FORGET_COMMAND) return forgetMe(event);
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
    /**
     * The gateway is live as of `at`, as the bot account `id`. `fetch` is `({ channelId, messageId })` → the
     * message's `{ images, moreImages }`, or null when Discord will never return it; it throws on an error that may pass.
     * `fetchThread` is `(threadId)` → its `thread` event, and throws when Discord does not return it.
     */
    connected: ({ id, at, fetch = null, fetchThread: readThread = null }) => {
      selfId = id;
      liveSince = at;
      fetchImages = fetch;
      fetchThread = readThread;
    },

    /** The gateway dropped. A resume replays missed events before it reports, so nothing is answered until `connected`. */
    disconnected: () => {
      liveSince = null;
    },

    /** Rebuild the note timers from stored rows, at start. */
    restoreNotes: () => notes.restore(),

    /** Embed the past answers the query model has no vectors for. Resolves to how many it embedded. */
    refreshPastAnswers: () => past.reembedStale(),

    /** At start and hourly: read the images past answers owe, then check the questions no check read yet. */
    screenPastAnswers: () => screenPastAnswers({ owedReads: true }),

    /** Drop the note timers, at shutdown. */
    stop: () => notes.stop(),

    /**
     * @param {Object} event - A normalized event
     * @param {Function} [post] - `(actions)` performs a message's actions. The player's next message waits for it,
     *   so that message sees the thread and the posts it made
     * @returns {Promise<Object[]>} The actions to perform, or the ones `post` performed
     */
    handle: async (event, post = async () => {}) => {
      if (event.type === 'message') return onMessage(event, post);
      if (event.type === 'thread') return onThread(event);
      if (event.type === 'command') return onCommand(event);
      if (event.type === 'reaction' || event.type === 'reactionClear') return onReaction(event);
      // Only logged messages change, whatever the setting says now.
      if (event.type === 'edit') {
        const attached = attachedOf(event);
        if (reading.has(event.id)) reading.set(event.id, attached);
        if (waiting.has(event.id)) {
          waiting.set(event.id, {
            ...waiting.get(event.id), content: event.content, images: event.images ?? [], moreImages: event.moreImages ?? 0
          });
        }
        DiscordHelpLog.edit(event.id, event.content, (stored) => keptReadings(stored, attached));
        await past.reembed(event.id);
        // An edited pair question waits for a new check.
        await screenPastAnswers();
      }
      // A deleted message leaves its pairs too (Q38).
      if (event.type === 'delete') DiscordBotData.forgetMessages(event.ids);
      if (event.type === 'threadDelete') DiscordBotData.forgetThread(event.id);
      if (event.type === 'reconcile') DiscordBotData.forgetMissing(event);

      return [];
    }
  };
};

/**
 * Perform a core's actions through a Discord port.
 *
 * Every post may ping only the user the action names, and never the player it replies to. A reply that cannot
 * go in its thread is posted in the channel, on the message.
 *
 * @param {Object[]} actions - From `handle`
 * @param {Object} port
 * @param {Function} port.reply - `({ channelId, messageId, content, allowedMentions })` → the posted message id
 * @param {Function} port.send - `({ channelId, content, allowedMentions })` → the posted message id
 * @param {Function} [port.openThread] - `({ channelId, messageId, name, autoArchiveMinutes })` starts a thread on a
 *   message, and returns when the message has one already
 * @param {Function} [port.react] - `({ channelId, messageId, emoji })` reacts to a message
 * @param {Function} [port.respond] - `({ content })` answers the slash command
 * @param {Object} [options]
 * @param {string} [options.botId] - The bot account, which the #help log names as the author of each post; a
 *   reply action needs it
 * @param {Function} [options.now] - Returns the current Date
 * @param {Function} [options.log] - Receives error lines
 */
const perform = async (actions, port, { botId, now = () => new Date(), log = console.error } = {}) => {
  const unopened = new Set();
  for (const action of actions) {
    if (action.type === 'commandReply') {
      await port.respond({ content: action.content });
      continue;
    }
    if (action.type === 'react') {
      await port.react({ channelId: action.channelId, messageId: action.messageId, emoji: action.emoji });
      continue;
    }
    if (action.type === 'openThread') {
      const { channelId, messageId, playerId, name } = action;
      try {
        await port.openThread({ channelId, messageId, name, autoArchiveMinutes: AUTO_ARCHIVE_MINUTES });
        DiscordThread.save({ threadId: messageId, askerId: playerId, title: name, archived: false, createdAt: now().toISOString() });
      } catch (error) {
        log(`Discord bot: could not open a thread, so the reply goes in the channel (${error.message}).`);
        unopened.add(messageId);
      }
      continue;
    }
    if (action.type !== 'reply') continue;
    const allowedMentions = { parse: [], users: action.mentionUserId ? [action.mentionUserId] : [], repliedUser: false };
    let threadId = unopened.has(action.threadId) ? null : action.threadId;
    for (const [index, content] of action.parts.entries()) {
      let posted = null;
      if (index === 0 && threadId !== null) {
        try {
          // Discord takes no reply reference across channels.
          posted = await port.send({ channelId: threadId, content, allowedMentions });
        } catch (error) {
          log(`Discord bot: could not post in a thread, so the reply goes in the channel (${error.message}).`);
          threadId = null;
        }
      }
      posted ??= index === 0
        ? await port.reply({ channelId: action.channelId, messageId: action.messageId, content, allowedMentions })
        : await port.send({ channelId: threadId ?? action.channelId, content, allowedMentions });
      const createdAt = now().toISOString();
      DiscordReply.record({
        messageId: posted,
        channelId: threadId ?? action.channelId,
        playerMessageId: action.messageId,
        playerId: action.playerId,
        part: index + 1,
        createdAt
      });
      DiscordHelpLog.record({
        messageId: posted,
        channelId: threadId ?? action.channelId,
        authorId: botId,
        content,
        replyTo: index === 0 && threadId === null ? action.messageId : null,
        createdAt
      });
    }
  }
};

module.exports = { COMMAND, FORGET_COMMAND, createBotCore, perform };
