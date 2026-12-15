const DiscordAnswerSource = require('../models/DiscordAnswerSource');
const DiscordUsage = require('../models/DiscordUsage');
const DiscordReply = require('../models/DiscordReply');
const DiscordHelpLog = require('../models/DiscordHelpLog');
const DiscordIgnoredPlayer = require('../models/DiscordIgnoredPlayer');
const DiscordNote = require('../models/DiscordNote');
const DiscordReaction = require('../models/DiscordReaction');
const DiscordBotData = require('../models/DiscordBotData');
const DiscordPair = require('../models/DiscordPair');
const DiscordSavedAnswer = require('../models/DiscordSavedAnswer');
const DiscordThread = require('../models/DiscordThread');
const {
  asShown, channelDiscussion, conversationOf, isPlayers, isScreenedClean, isThreadHeld, madeAt, messagesBefore, threadConversation
} = require('./conversations');
const DiscordLimit = require('../models/DiscordLimit');
const { MODEL_ROLES } = require('../config/discordBot');
const { RATINGS, SOLVED_AFTER, STAFF_DECISIONS, postButtons } = require('./buttons');
const { ceilingPaused, liftCeiling } = require('./ceiling');
const { LIMIT_EMOJI, overLimit } = require('./limits');
const { hasReadings, isEmptyRow, keptReadings, readImages, withTranscription } = require('./images');
const {
  ANSWER_SCHEMA, CHECK_FLAGS, CHECK_SCHEMA, CHECK_SYSTEM, FIXED_REPLIES, IGNORE_REPLIES, answerSystemPrompt, checkContent, questionContent
} = require('./persona');
const { isTooShort, readMoreLine, splitReply, stripWikiLinks, threadName } = require('./text');
const { GUIDE_HITS, guideIndexOf } = require('./guideSearch');
const { GUIDE_TOOL_ROUNDS, READ_GUIDE_TOOL, createGuideTool, isGuideSection, sectionBlock } = require('./guideTools');
const { SEARCH_PAST_ANSWERS, SEARCH_PAST_ANSWERS_TOOL, createPastAnswers, createPastTool } = require('./pastAnswers');
const { createModelChange } = require('./modelChange');
const { createNoteKeeper } = require('./notes');
const { createQueryEmbedder } = require('./queryEmbedder');
const { createSavedAnswers } = require('./savedAnswers');
const { buttonsOf, createSolvedThreads, editButtons, moveSolvedButton, placeMark, removeMark } = require('./solved');
const { createStaffChannel, deleteStaffPost, placeStaffPost } = require('./staffChannel');

/** The admin slash command and its subcommands. */
const COMMAND = 'morphie';
/** The command any member runs to delete what the bot stores about them (Q31). */
const FORGET_COMMAND = 'forget-me';
/** The command any member runs to stop the bot's replies to them, and to turn them back on (Q32). */
const IGNORE_COMMAND = 'ignore-me';

const ANSWER_MAX_TOKENS = 1500;
const CHECK_MAX_TOKENS = 200;

/** A thread archives after 3 quiet days (Q13). */
const AUTO_ARCHIVE_MINUTES = 4320;

/** The ids of a message or edit's first 4 images, and how many images it has. */
const attachedOf = (event) => ({
  ids: (event.images ?? []).map(({ id }) => id),
  total: (event.images?.length ?? 0) + (event.moreImages ?? 0)
});

/** An embedder with no model: keyword search only. */
const NO_EMBEDDER = createQueryEmbedder({ models: {} });

/**
 * The bot core: a normalized Discord event in, a list of actions out. It holds no Discord or SDK objects.
 *
 * Events:
 * - `{ type: 'message', id, channelId, parentId, authorId, authorIsBot, content, replyTo, replyToAuthorId, images,
 *   moreImages, createdAt, missed }`; `parentId` is the thread's parent channel, or null; `replyTo` is the message
 *   it is a Discord reply to, and `replyToAuthorId` who wrote that one when Discord says, or null; `images` is the first 4 readable images, `{ url, contentType }` each, and `moreImages` counts the
 *   readable ones beyond them; `createdAt` is epoch milliseconds; `missed` marks a message read from history
 *   after a reconnect, which is logged and never answered
 * - `{ type: 'edit', id, content, images, moreImages, editedAt }`; `editedAt` is when someone last edited the message, in epoch
 *   milliseconds, or null
 * - `{ type: 'delete', ids }`
 * - `{ type: 'reconcile', channelId, seenIds, markedIds, from, until }`: a history read after a fresh connect saw
 *   `seenIds` in a channel or thread from `from` (ISO, inclusive; null from its first row) to `until` (ISO,
 *   exclusive), so every other logged message of that span was deleted; `markedIds` are the seen ones with the
 *   bot's own ✅
 * - `{ type: 'sources' }`: that read is done, so look in Discord for the sources of saved answers the log no longer holds
 * - `{ type: 'thread', id, parentId, creatorId, starter, name, archived }`: a thread was created, changed, or read
 *   from Discord; `starter` is the message it was started on, `{ authorId, isBot }`, or null for none
 * - `{ type: 'threadDelete', id }`
 * - `{ type: 'press', messageId, userId, action }`: a press on a button of one of the bot's posts
 * - `{ type: 'reaction', channelId, parentId, messageId, userId, emoji, added }`, and `{ type: 'reactionClear',
 *   channelId, messageId, emoji }` when a message lost all its reactions, or all of one `emoji`: the user's ✅ marks a
 *   thread solved, and the removal of the bot's reopens it. No reaction is a rating (Q30)
 * - `{ type: 'command', name, subcommand, userId, isAdmin }`
 * - `{ type: 'hour' }`: once an hour while connected, with the missed history read: delete the expired answers, judge the
 *   quiet threads, and write the answers that wait, then bring every staff post in line
 *
 * Actions:
 * - `{ type: 'openThread', channelId, messageId, playerId, name }`: before the reply that goes in it
 * - `{ type: 'reply', kind, channelId, messageId, threadId, playerId, parts, mentionUserId, pingPlayer, joinIds,
 *   sources }`; `kind` is `answer`, `handoff` or `decline`; `channelId` is where the message is, and `threadId` the thread that
 *   gets the reply to a channel message, or null; `pingPlayer` marks a reply that starts with the player's mention;
 *   `joinIds`, when there, names the player's earlier channel messages that belong to the thread once the reply is in it;
 *   `sources`, on the answer model's reply, is what it used, `{ answerIds, threadIds, sectionId }`, stored for an answer only
 * - `{ type: 'updateButtons', components }`: the pressed message's buttons, or null to leave them as they are. It
 *   also acknowledges the press
 * - `{ type: 'editButtons', channelId, messageId, components }`: the buttons of another post of the bot's
 * - `{ type: 'mark', threadId, channelId, messageId, firstPostId }`: the bot's ✅ on a solved thread's question, or on the
 *   thread's first post when the question is no message in #help; `firstPostId` is null when nothing can go there
 * - `{ type: 'unmark', threadId, channelId, messageId }`: remove that ✅
 * - `{ type: 'staffPost', threadId, channelId, messageId, content, components, shown, writtenAt, isCleared, isEditOnly }`: a
 *   saved answer's post in the staff channel, new when `messageId` is null. `shown` and `writtenAt` are stored once it is up.
 *   `isCleared` marks one whose old text had to go. With `isEditOnly`, a post that is gone from Discord gets no new one
 * - `{ type: 'deleteStaffPost', channelId, messageId }`
 * - `{ type: 'react', channelId, messageId, emoji }`
 * - `{ type: 'commandReply', content }`: a private reply to who ran the command or pressed the button
 *
 * @param {Object} deps
 * @param {Function} deps.settings - Returns the current `discord_bot` value
 * @param {Function} deps.writeSettings - Stores a new `discord_bot` value
 * @param {Function} deps.helpPack - Returns the loaded pack, or null before the first sync
 * @param {{ complete: Function }} deps.model - The model adapter
 * @param {ReturnType<import('./queryEmbedder').createQueryEmbedder>} [deps.embedder]
 * @param {Function} deps.alert - Sends an admin alert
 * @param {Function} [deps.now] - Returns the current Date
 * @param {Function} [deps.log] - Receives error lines, and what a change of the query model did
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
  let fetchSource = null;
  let selfRoleId = () => null;
  let guildId = () => null;
  const past = createPastAnswers({ embedder });
  const modelChange = createModelChange({ embedder, past, log });

  const inHelp = (event, channelId) => channelId !== null
    && (event.channelId === channelId || event.parentId === channelId);

  const replyAction = (event, kind, reply, { link = '', mentionUserId = null, pingPlayer = false } = {}) => {
    const tail = [link, mentionUserId ? `<@${mentionUserId}>` : ''].filter(Boolean).join('\n');

    return [{
      type: 'reply', kind, channelId: event.channelId, messageId: event.id, threadId: null, playerId: event.authorId,
      parts: splitReply(pingPlayer ? `<@${event.authorId}> ${reply}` : reply, { tail }), mentionUserId, pingPlayer
    }];
  };

  /** The bot's own mentions: its account, and the role Discord gave it. */
  const selfMentions = () => [`<@${selfId}>`, `<@!${selfId}>`, ...(selfRoleId() ? [`<@&${selfRoleId()}>`] : [])];

  const mentionsSelf = (content) => selfMentions().some((mention) => content.includes(mention));

  /** Text as the models read it: the bot's mention as its name. */
  const named = (content) => selfMentions().reduce((text, mention) => text.replaceAll(mention, '@Morphie'), content);

  /** Whether a message calls the bot: a mention of it, or a reply to one of its posts (Q2, Q3). */
  // /forget-me and retention delete the rows of posts that still stand in Discord.
  const isCall = ({ content, replyTo, replyToAuthorId }) => mentionsSelf(content)
    || (Boolean(replyToAuthorId) && replyToAuthorId === selfId) || Boolean(replyTo && DiscordReply.get(replyTo));

  /** Record a call. One whose message was erased while it ran is linked to nobody. */
  const record = (event, kind, modelId, result, price) => {
    const isLogged = DiscordHelpLog.get(event.id) !== undefined;
    DiscordUsage.record({
      createdAt: now().toISOString(), kind, model: modelId, playerId: isLogged ? event.authorId : null, messageId: isLogged ? event.id : null,
      tokens: result.usage, price
    });
  };

  /** The message as the log holds it now: an edit before the reply is read, and a deleted message is null. */
  const storedText = (event) => DiscordHelpLog.get(event.id)?.content ?? null;

  /** The check's verdict on `text` and its image readings, or null when it has none; the message keeps it as its screen. */
  const check = async (event, text, config, { hits, pastHits }, earlier, transcription = null, from = 'asker', discussion = []) => {
    const verdict = await callCheck(event, config, checkContent(hits, named(text), earlier, pastHits, transcription, from, discussion));
    DiscordHelpLog.setScreen(event.id, text, verdict ? (verdict.explicit ? 'explicit' : 'clean') : 'failed', transcription);

    return verdict;
  };

  /** The check of one logged message, read alone. */
  const checkAlone = ({ messageId, authorId, content, transcription }, config, from) => (
    check({ id: messageId, authorId }, content, config, { hits: [], pastHits: [] }, [], transcription, from)
  );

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

  /**
   * The earlier messages the answer model may read, as the log holds them now. A player's post no check read is
   * checked first, on its text and the readings it has.
   */
  const screened = async (earlier, config) => {
    const current = () => earlier.flatMap(({ messageId, role }) => {
      const row = DiscordHelpLog.get(messageId);
      const shown = row && asShown({ ...row, role });

      return shown ? [shown] : [];
    });
    await Promise.all(current().filter((row) => isPlayers(row) && row.screen === null && !isEmptyRow(row))
      .map(({ messageId, role }) => checkAlone(DiscordHelpLog.get(messageId), config, role)));

    return current().filter(isScreenedClean).map((row) => ({ ...row, content: named(row.content) }));
  };

  /** The answer to the text the check passed, never to a later edit of it. */
  const answer = async (event, text, config, pack, { index, embed, hits, pastHits }, earlier, transcription, { from, userId, pingPlayer }) => {
    // Only a player message the check read as clean reaches the answer model (HB-Q45).
    const seen = await screened(earlier, config);
    if (ceilingPaused(now(), config.dailyCeiling, alert)) return { actions: [] };
    if (storedText(event) === null) return { actions: [] };
    const modelId = config.models.answer;
    const tools = toolsFor({ index, embed, hits, pastHits });
    let result;
    try {
      result = await model.complete({
        model: modelId,
        system: answerSystemPrompt(pack),
        messages: [{
          role: 'user',
          content: questionContent(hits.map(sectionBlock).join('\n\n'), named(text), seen, {
            past: pastHits, note: DiscordNote.get(event.authorId)?.note ?? null, transcription, from
          })
        }],
        schema: ANSWER_SCHEMA,
        maxTokens: ANSWER_MAX_TOKENS,
        tools: [READ_GUIDE_TOOL, SEARCH_PAST_ANSWERS_TOOL],
        runTool: tools.run,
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
    if (!reply && !link) {
      if (!handoff) {
        const problem = result.output ? 'an empty reply' : 'nothing usable';
        log(`Discord bot: the answer call returned ${problem} (${result.stopReason ?? 'no stop reason'}).`);
      }
      return callUser(event, 'handoff', { userId, pingPlayer });
    }
    const kind = handoff ? 'handoff' : 'answer';
    const actions = replyAction(event, kind, reply, { link, mentionUserId: handoff ? userId : null, pingPlayer });
    const sources = { ...tools.answersUsed(result.output.pastAnswerIds), sectionId: link ? section.id : null };

    return { kind, actions: actions.map((action) => ({ ...action, sources })) };
  };

  /** A fixed one-line reply that ends with the user's mention, unless `userId` is null. */
  const callUser = (event, kind, { userId, pingPlayer, text = FIXED_REPLIES[kind] }) => {
    const line = [text, ...(userId ? [`<@${userId}>`] : [])].join(' ');

    return { kind, actions: replyAction(event, kind, line, { pingPlayer }).map((action) => ({ ...action, mentionUserId: userId })) };
  };

  /** One answer's tools: each call goes to the tool it names, and `answersUsed` reads the past answers the model says it used. */
  const toolsFor = ({ index, embed, hits, pastHits }) => {
    const guide = createGuideTool({ index, embed, held: hits });
    const pastTool = createPastTool({ past, embed, held: pastHits });

    return {
      run: (name, input) => (name === SEARCH_PAST_ANSWERS ? pastTool.run(name, input) : guide.run(name, input)),
      answersUsed: pastTool.used
    };
  };

  /** The guide index, the query embedder, and the top guide hits and past answers for a message and the player's earlier messages. */
  const search = async (event, pack, earlier, transcription) => {
    const index = guideIndexOf(pack);
    const query = [
      ...earlier.filter(isPlayers).map((row) => withTranscription(row.content, row.transcription)),
      withTranscription(named(event.content), transcription)
    ].join('\n');
    const vector = await embedder.query(query);

    return {
      index,
      embed: embedder.query,
      hits: index.search(query, { vector, limit: GUIDE_HITS }),
      pastHits: past.search(vector)
    };
  };

  /** Whether a check or an image read may call the model now: enabled, not paused, priced, and under the ceiling. */
  const mayRead = (config) => config.enabled && !config.paused && Boolean(config.prices[config.models.check])
    && !ceilingPaused(now(), config.dailyCeiling, alert);

  /**
   * An image read of one logged message, for a pair or a summary (Q10, Q11): its images from `given`, or fetched from
   * Discord for fresh links. A gated read, a failed fetch, or a first read that fails leaves the read owed to the hourly
   * recheck, where a read that calls the model is the recheck's last. Resolves to `read` when it stored a transcription,
   * `failed` when a later try may, or `none`.
   *
   * @param {string} messageId
   * @param {Object} [options]
   * @param {{ images: Object[], moreImages: number }} [options.given] - The message's images as it arrived
   * @param {boolean} [options.retry] - The hourly recheck's read
   */
  const readLoggedImages = async (messageId, { given, retry = false } = {}) => {
    const row = DiscordHelpLog.get(messageId);
    if (!row || row.transcription !== null) {
      if (row) DiscordHelpLog.setImageReadOwed(messageId, false);
      return 'none';
    }
    const config = settings();
    if (!mayRead(config)) {
      DiscordHelpLog.setImageReadOwed(messageId, true);
      return 'failed';
    }
    let found = given;
    if (!found) {
      try {
        if (!fetchImages) throw new Error('no Discord connection');
        found = await fetchImages({ channelId: row.channelId, messageId });
      } catch (error) {
        log(`Discord bot: could not fetch a message to read its images (${error.message}).`);
        DiscordHelpLog.setImageReadOwed(messageId, true);
        return 'failed';
      }
    }
    // Nothing to read: Discord will never return it, it left the log, or no images are left.
    if (!found || found.images.length === 0 || !DiscordHelpLog.get(messageId)) {
      DiscordHelpLog.setImageReadOwed(messageId, false);
      return 'none';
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
    if (read.status !== 'read') return read.status === 'failed' ? 'failed' : 'none';
    DiscordHelpLog.setPairTranscription(messageId, read.transcription);

    return DiscordHelpLog.get(messageId)?.transcription ? 'read' : 'none';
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
      if (await readLoggedImages(messageId, { retry: true }) === 'read') await past.reembed(messageId);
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
        await checkAlone(row, config);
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

  /**
   * Read the images, search, check, then route: the answer model sees only a support question that passes every flag.
   *
   * @param {Object} event
   * @param {Object} config
   * @param {Object} pack
   * @param {Object[]} earlier - The conversation before the message
   * @param {Object} terms
   * @param {string} terms.from - The role of who wrote the message
   * @param {boolean} terms.called - Whether it calls the bot
   * @param {string|null} terms.userId - The user, when a hand-off or a decline pings them
   * @param {boolean} terms.pingPlayer - Whether the reply pings who wrote the message
   * @param {Object[]} [terms.discussion] - The channel's discussion around an uncalled channel message
   */
  const route = async (event, config, pack, earlier, terms) => {
    const { from, called, discussion = [] } = terms;
    // A call needs no text of its own.
    const passes = (text) => called || !isTooShort(text);
    const outcome = await readOf(event, config);
    if (ceilingPaused(now(), config.dailyCeiling, alert)) return { actions: [] };
    if (outcome === 'explicit') return callUser(event, 'decline', terms);
    // A failed read leaves the typed text, when it is a question alone (Q13).
    if (outcome === null && !passes(event.content)) return { actions: [] };

    const context = earlier.map((row) => ({ ...row, content: named(row.content) }));
    let found;
    try {
      found = await search(event, pack, context, outcome);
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
    if (!transcription && !passes(text)) return { actions: [] };
    let verdict = await check(event, text, config, found, context, transcription, from, discussion);
    // An edit during the check gets one check of its own; a later edit is not read (Q46).
    const edited = DiscordHelpLog.get(event.id);
    const kept = edited ? afterEdit(transcription, edited.transcription) : transcription;
    if (verdict && edited && (edited.content !== text || kept !== transcription) && !ceilingPaused(now(), config.dailyCeiling, alert)) {
      text = edited.content;
      transcription = kept;
      if (!transcription && !passes(text)) return { actions: [] };
      verdict = await check(event, text, config, found, context, transcription, from, discussion);
    }
    // Before the verdict test, so a check that reaches the ceiling alerts even when its output is unusable.
    if (ceilingPaused(now(), config.dailyCeiling, alert) || !verdict) return { actions: [] };
    if (verdict.explicit) return callUser(event, 'decline', terms);
    if (!verdict.isSupportQuestion) return { actions: [] };
    // Chat about a topic the channel already discusses, asking nothing.
    if (discussion.length > 0 && verdict.continuesDiscussion === true) return { actions: [] };
    const routed = verdict.needsHuman || !verdict.answerable
      ? callUser(event, 'handoff', terms)
      : await answer(event, text, config, pack, found, earlier, transcription, terms);

    return { ...routed, title: verdict.title };
  };

  /** The routed actions where they go: a channel message's post goes in its thread, opened first when it has none (Q1). */
  const placed = (event, threadId, { actions, title }, joinIds) => {
    if (event.parentId !== null || actions.length === 0) return actions;
    // A thread deleted while the models ran is no place for the post.
    const target = threadId !== null && DiscordThread.get(threadId) ? threadId : event.id;
    const inThread = actions.map((action) => ({ ...action, threadId: target, ...(joinIds.length > 0 ? { joinIds } : {}) }));
    if (DiscordThread.get(target)) return inThread;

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
    const isNew = !DiscordThread.get(event.id);
    // While disabled, only a thread stored before changes.
    if (!config.enabled && isNew) return [];
    const askerId = askerOf(event, config.userId);
    // A row made again brings back nobody who ran /forget-me since the thread began.
    const isForgotten = isNew && askerId !== null && DiscordBotData.isForgotten(askerId, madeAt(event.id));
    DiscordThread.save({
      threadId: event.id, askerId: isForgotten ? null : askerId, title: isForgotten ? null : event.name, archived: event.archived,
      createdAt: now().toISOString()
    });
    if (isNew) saved.onThreadKnownAgain(event.id);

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

  /**
   * The thread a player's channel message belongs to, kept on its log row, or null: the thread of theirs it replies
   * into (Q5), or the one whose first bot post it came before.
   */
  const joinThread = (event) => {
    const repliedIn = event.replyTo ? DiscordThread.ofMessage(event.replyTo) : null;
    const own = repliedIn !== null && DiscordThread.get(repliedIn).askerId === event.authorId ? repliedIn : null;
    const threadId = own ?? DiscordThread.openAt(event.authorId, event.id);
    if (threadId !== null) DiscordHelpLog.setThread(event.id, threadId);

    return threadId;
  };

  const turns = new Map();

  /** Run one key's messages one at a time, in the order they came: a player's, or a thread's. */
  const inTurn = (key, run) => {
    const turn = (turns.get(key) ?? Promise.resolve()).then(run);
    const ended = turn.catch(() => {}).then(() => {
      if (turns.get(key) === ended) turns.delete(key);
    });
    turns.set(key, ended);

    return turn;
  };

  const notes = createNoteKeeper({ settings, model, alert, mayRead, checkAlone, now, log, schedule, cancel });
  const saved = createSavedAnswers({
    settings, model, mayRead, checkAlone, named, now, log,
    readImagesOf: readLoggedImages,
    vectors: past.vectors,
    record: (modelId, result, price) => {
      DiscordUsage.record({
        createdAt: now().toISOString(), kind: 'note', model: modelId, playerId: null, messageId: null, tokens: result.usage, price
      });
      ceilingPaused(now(), settings().dailyCeiling, alert);
    },
    setSolved: (threadId, solved, post) => solvedThreads.judged(threadId, solved, post),
    touch: (threadId) => staff.touch(threadId),
    learnThread: (threadId) => threadOf({ channelId: threadId })
  });
  const solvedThreads = createSolvedThreads({ settings, inHelp, inTurn, threadOf, selfId: () => selfId, saved, log });
  const staff = createStaffChannel({ settings, inTurn, guildId: () => guildId(), solvedThreads });

  /** Messages that wait for their author's turn and their thread's, by id: an edit meanwhile updates them. */
  const waiting = new Map();

  /**
   * Answer a message in its author's turn, then its thread's, so each answer sees the posts before it.
   *
   * @param {Object} event
   * @param {Function} post - Performs the actions
   * @param {Function} threadIdOf - The thread the message is in or belongs to, or null, read in the author's turn
   */
  const respond = (event, post, threadIdOf) => {
    waiting.set(event.id, event);

    return inTurn(event.authorId, async () => {
      const threadId = await threadIdOf();

      return inTurn(`thread:${threadId ?? event.id}`, async () => {
        const latest = waiting.get(event.id);
        waiting.delete(event.id);
        const actions = await answerMessage(latest, threadId);
        await post(actions);

        return actions;
      });
    });
  };

  /** Pair the user's message with the question it answers, with each side's images read first. */
  const learnFrom = async (event, config) => {
    const read = new Set();
    const readOnce = async (messageId, given) => {
      if (read.has(messageId)) return;
      read.add(messageId);
      await readLoggedImages(messageId, { given });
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
  };

  /**
   * The user's message: it holds the thread it is in or replies into (Q3, Q17), whose saved answer it then goes in.
   * Outside a thread it teaches by itself. Only a call in a thread gets an answer.
   */
  const onUserMessage = async (event, post, { config, missed }) => {
    const joinedId = event.parentId === null && event.replyTo ? DiscordThread.ofMessage(event.replyTo) : null;
    if (joinedId !== null) DiscordHelpLog.setThread(event.id, joinedId);
    const inThread = event.parentId !== null || joinedId !== null;
    // Only a stored thread is judged.
    if (event.parentId !== null) await threadOf(event);
    const actions = missed || !inThread || !isCall(event)
      ? []
      : await respond(event, post, async () => joinedId ?? (await threadOf(event))?.threadId ?? null);
    if (!inThread) {
      try {
        await learnFrom(event, config);
      } catch (error) {
        log(`Discord bot: a past answer was not stored (${error.message}).`);
      }
    }

    return actions;
  };

  /** A player's post after the user's decision shows on the staff post (Q15). */
  const touchDecided = ({ id, channelId, parentId, authorId }) => {
    if (authorId === settings().userId) return;
    const threadId = parentId === null ? DiscordThread.ofMessage(id) : channelId;
    if (threadId !== null && DiscordSavedAnswer.get(threadId)?.decided) staff.touch(threadId);
  };

  const onMessage = async (event, post) => {
    const config = settings();
    if (!config.enabled || !inHelp(event, config.channelId)) return [];
    if (event.authorIsBot || event.authorId === selfId || gone.has(event.id) || goneThreads.has(event.channelId)) return [];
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
      createdAt: new Date(event.createdAt).toISOString(),
      imageCount: attachedOf(event).total
    });
    if (event.authorId === config.userId) return onUserMessage(event, post, { config, missed });
    if (missed) {
      // The player's message before it may still be on its way to a thread.
      return inTurn(event.authorId, async () => {
        if (event.parentId === null) joinThread(event);
        return [];
      });
    }

    return respond(event, post, async () => (
      event.parentId === null ? joinThread(event) : (await threadOf(event))?.threadId ?? null
    ));
  };

  /** Whether a message may get an answer, with the conversation before it, or null when the bot stays out. */
  const admitted = (event, thread, { called, config }) => {
    if (thread && !called && event.authorId !== thread.askerId) return null;
    // The user's channel reply to the message counts before a thread exists.
    if (!called && isThreadHeld(thread?.threadId ?? event.id, config.userId)) return null;
    if (thread) return threadConversation(event, thread, config.userId);
    const conversation = conversationOf(event, config.userId);

    return conversation?.held ? null : conversation?.earlier ?? [];
  };

  /** Whether a message gets no reply because its author is ignored. A call still gets one (Q33). */
  const isIgnored = (event) => DiscordIgnoredPlayer.has(event.authorId) && !isCall(event);

  /** Answer one message, in its turn. `threadId` is the thread it is in or belongs to, or null. */
  const answerMessage = async (event, threadId) => {
    const config = settings();
    // Switched off, or the message deleted, while it waited.
    if (!config.enabled || !DiscordHelpLog.get(event.id)) return [];
    const thread = threadId === null ? undefined : DiscordThread.get(threadId);
    if (event.parentId !== null && !thread) return [];
    if (isIgnored(event)) return [];
    const called = Boolean(thread) && isCall(event);
    // A readable image passes the short-message bar (Q2), and so does a call.
    if (!called && isTooShort(event.content) && !(event.images?.length > 0)) return [];
    const earlier = admitted(event, thread, { called, config });
    if (earlier === null) return [];
    const pack = helpPack();
    if (!pack || config.paused) return [];
    const at = now();
    if (ceilingPaused(at, config.dailyCeiling, alert)) return [];

    const fromUser = event.authorId === config.userId;
    const slot = { playerId: event.authorId, messageId: event.id, createdAt: at.toISOString() };
    const window = overLimit(event.authorId, at, config.limits);
    if (window) {
      return DiscordLimit.spendReaction({ ...slot, window })
        ? [{ type: 'react', channelId: event.channelId, messageId: event.id, emoji: LIMIT_EMOJI }]
        : [];
    }
    if (MODEL_ROLES.some((role) => !config.prices[config.models[role]])) return [];

    // Held before the model calls, so a burst of messages cannot pass the limit together.
    const slotId = fromUser ? null : DiscordLimit.claim({ ...slot, kind: 'answer' });
    const role = thread && event.authorId !== thread.askerId ? 'member' : 'asker';
    let routed = { actions: [] };
    let joinIds = [];
    try {
      // No check read what an ignored player posted before this call.
      const before = threadId === null && earlier.length === 0 && DiscordIgnoredPlayer.has(event.authorId)
        ? await screened(messagesBefore(event, config.userId), config)
        : [];
      joinIds = before.map(({ messageId }) => messageId);
      const discussion = thread || isCall(event)
        ? []
        : channelDiscussion(event, config.userId, new Set([...earlier, ...before].map(({ messageId }) => messageId)))
          .map((row) => ({ ...row, content: named(row.content) }));
      if (before.length === 0 || !ceilingPaused(now(), config.dailyCeiling, alert)) {
        routed = await route(event, config, pack, [...earlier, ...before], {
          from: fromUser ? 'user' : role,
          called,
          // A user who calls needs no ping.
          userId: fromUser ? null : config.userId,
          pingPlayer: !fromUser && repliesIntoOlder(event, threadId),
          discussion
        });
      }
      // Deleted while the models ran.
      if (!DiscordHelpLog.get(event.id)) routed = { actions: [] };
      if (!called && isSilenced(event, threadId, routed.kind, config, joinIds)) routed = { actions: [] };
      // Ignored while the models ran.
      if (isIgnored(event)) routed = { actions: [] };
    } finally {
      if (slotId !== null) {
        if (routed.actions.length === 0) DiscordLimit.release(slotId);
        else DiscordLimit.settle(slotId, routed.kind);
      }
    }
    if (routed.actions.length > 0) notes.touch(event.authorId);

    return placed(event, threadId, routed, joinIds);
  };

  /** Whether a channel message got to its thread by a reply to an older message, which Discord tells nobody there of (Q5). */
  const repliesIntoOlder = (event, threadId) => event.parentId === null && threadId !== null
    && DiscordThread.openAt(event.authorId, event.id) !== threadId;

  /** The player's channel messages that wait and would join the thread this one opens. */
  const joiningNext = ({ authorId }) => [...waiting.values()]
    .filter((each) => each.authorId === authorId && each.parentId === null && !DiscordThread.ofMessage(each.replyTo))
    .map(({ id }) => id);

  /** Whether an uncalled post stays unsent: the user stepped in while the models ran, or the thread had its one hand-off (Q21). */
  const isSilenced = (event, threadId, kind, config, joinIds) => {
    const held = threadId === null ? [event.id, ...joinIds, ...joiningNext(event)] : [threadId];
    if (held.some((id) => isThreadHeld(id, config.userId))) return true;

    return kind !== 'answer' && threadId !== null && DiscordThread.get(threadId)?.handedOff === true;
  };

  const commandReply = (content) => [{ type: 'commandReply', content }];

  /**
   * The asker's 👎 on an answer in their thread calls the user, once per thread (Q25). It waits for the thread's
   * turn, so an answer in progress there can hand off first.
   */
  const callAfterMiss = ({ messageId, userId }, { channelId, playerMessageId }, post) => {
    // An inline answer can have a thread that someone opened by hand.
    const threadId = DiscordThread.get(channelId)?.threadId ?? DiscordThread.ofMessage(playerMessageId);
    if (threadId === null) return [];

    return inTurn(`thread:${threadId}`, async () => {
      const config = settings();
      const thread = DiscordThread.get(threadId);
      if (!thread || thread.askerId !== userId || thread.handedOff || isThreadHeld(threadId, config.userId)) return [];
      // Taken back while it waited.
      if (!DiscordReaction.has({ messageId, userId, emoji: RATINGS.down })) return [];
      if (!config.enabled || config.paused || ceilingPaused(now(), config.dailyCeiling, alert)) return [];
      const line = callUser({ id: messageId, channelId, authorId: userId }, 'handoff', {
        userId: config.userId, pingPlayer: false, text: FIXED_REPLIES.missed
      });
      const actions = line.actions.map((action) => ({ ...action, threadId: threadId === channelId ? null : threadId }));
      await post(actions);

      return actions;
    });
  };

  /**
   * A press on a button. Discord takes an answer to a press for 3 seconds, so the buttons update
   * before any other work. While disabled, a press only takes a rating back.
   */
  const onPress = async ({ messageId, userId, action }, post) => {
    if (Object.hasOwn(SOLVED_AFTER, action)) return solvedThreads.onPress({ messageId, userId, action }, post);
    if (Object.hasOwn(STAFF_DECISIONS, action)) return staff.onPress({ messageId, userId, action }, post);
    const config = settings();
    const emoji = Object.hasOwn(RATINGS, action) ? RATINGS[action] : null;
    const reply = emoji === null ? undefined : DiscordReply.get(messageId);
    const press = { messageId, userId, emoji };
    const accepted = reply?.rated === true && (config.enabled || DiscordReaction.has(press));
    if (accepted) {
      DiscordReaction.toggle({ ...press, createdAt: now().toISOString() });
      for (const threadId of DiscordAnswerSource.savedOf(messageId)) staff.touch(threadId);
    }
    const update = [{ type: 'updateButtons', components: accepted ? buttonsOf(messageId) : null }];
    await post(update);
    if (!accepted) return update;

    // In turn, so the pair ends as the newest press left the rating.
    await inTurn(`pair:${reply.playerMessageId}`, () => past.refreshBotPair(messageId, config.userId));

    return [...update, ...(action === 'down' ? await callAfterMiss(press, reply, post) : [])];
  };

  /** `/forget-me`: every row about the member who runs it, except an `/ignore-me` setting (Q35, HB-Q31, HB-Q43, HB-Q44). */
  const forgetMe = (event) => {
    const { userId } = settings();
    if (event.userId === userId) return commandReply("Your #help replies are the operator's, so they stay.");
    notes.forget(event.userId);
    let ignored;
    try {
      ignored = DiscordIgnoredPlayer.has(event.userId);
      saved.onErased(DiscordBotData.forgetPlayer(event.userId, userId, now().toISOString()));
    } catch (error) {
      log(`Discord bot: /${FORGET_COMMAND} failed (${error.message}).`);
      return commandReply('Something went wrong, and nothing was deleted. Please try again later.');
    }

    return commandReply([
      'Done. I deleted my note about you, your #help messages in my log, my replies to you and their ratings, the ratings you gave, and your reply counts.',
      'The records of what each reply cost stay, with nothing that links them to you.',
      'The answers I saved from your threads or your messages are gone too.',
      "I also removed your messages from past answers. The operator's replies stay, without your messages.",
      ...(ignored ? [IGNORE_REPLIES.kept] : [])
    ].join(' '));
  };

  /** `/ignore-me`: switch the replies to the member who runs it off, or back on (Q32). */
  const ignoreMe = (event) => {
    if (event.userId === settings().userId) return commandReply(IGNORE_REPLIES.operator);
    let ignored;
    try {
      ignored = DiscordIgnoredPlayer.toggle(event.userId, now().toISOString());
    } catch (error) {
      log(`Discord bot: /${IGNORE_COMMAND} failed (${error.message}).`);
      return commandReply(IGNORE_REPLIES.failed);
    }
    if (ignored) notes.forget(event.userId);

    return commandReply(ignored ? IGNORE_REPLIES.on : IGNORE_REPLIES.off);
  };

  const onCommand = (event) => {
    if (event.name === FORGET_COMMAND) return forgetMe(event);
    if (event.name === IGNORE_COMMAND) return ignoreMe(event);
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

  /**
   * An edit in Discord. The saved answers written from the message lose their text when it changed. Without a log row to
   * compare with, an edit after the text was written counts: Discord also sends an edit for a pin or a link preview.
   */
  const onEdit = async (event) => {
    const { userId } = settings();
    const uses = DiscordSavedAnswer.usingPost(event.id);
    // A button update arrives as an edit of the bot's own post, and the log keeps what the bot wrote.
    if (DiscordReply.get(event.id) || uses.some(({ authorId }) => authorId === selfId)) return;
    // Only logged messages change, whatever the setting says now.
    const attached = attachedOf(event);
    if (reading.has(event.id)) reading.set(event.id, attached);
    if (waiting.has(event.id)) {
      waiting.set(event.id, {
        ...waiting.get(event.id), content: event.content, images: event.images ?? [], moreImages: event.moreImages ?? 0
      });
    }
    const isLogged = DiscordHelpLog.get(event.id) !== undefined;
    const isChanged = DiscordHelpLog.edit(event.id, event.content, attached.total, (stored) => keptReadings(stored, attached));
    for (const { threadId, authorId, updatedAt } of uses) {
      const isNewer = (event.editedAt ?? 0) > Date.parse(updatedAt);
      if (isLogged ? isChanged : isNewer) saved.onEdited(threadId, { byUser: authorId === userId });
    }
    if (!isChanged) return;
    // The bot's answer fits the old question only.
    if (DiscordReply.partsOf(event.id).length > 0) DiscordPair.removeBot(event.id);
    await past.reembed(event.id);
    // An edited pair question waits for a new check.
    await screenPastAnswers();
  };

  /**
   * What went since the last hourly run. History read before that can still tell of it. Threads are apart, because a
   * thread has the id of its question and outlives it.
   */
  const gone = new Set();
  const goneThreads = new Set();

  /** Messages deleted in Discord leave every pair and saved answer too (Q18, HB-Q38). */
  const onDelete = (messageIds, post) => {
    for (const id of messageIds) gone.add(id);
    saved.onErased(DiscordBotData.forgetMessages(messageIds, settings().userId));

    return solvedThreads.onDelete(messageIds, post);
  };

  /** The sources no log row tells of that still need a look in Discord, for a delete or an edit the bot missed. */
  let unseenSources = [];

  /** Look at each unseen source once. One Discord did not answer for waits for the next hourly run. */
  const checkSources = async (post) => {
    const sources = unseenSources;
    unseenSources = [];
    for (const source of sources) {
      let found;
      try {
        found = await fetchSource(source);
      } catch (error) {
        log(`Discord bot: could not look for a saved answer's source (${error.message}).`);
        unseenSources.push(source);
        continue;
      }
      if (found === null) await onDelete([source.messageId], post);
      else await onEdit(found);
    }
  };

  const onEvent = async (event, post) => {
    if (event.type === 'message') return onMessage(event, post);
    if (event.type === 'thread') return onThread(event);
    if (event.type === 'command') {
      const actions = onCommand(event);
      await post(actions);
      return actions;
    }
    if (event.type === 'press') return onPress(event, post);
    if (event.type === 'reaction' || event.type === 'reactionClear') return solvedThreads.onReaction(event, post);
    if (event.type === 'reconcile') {
      saved.onErased(DiscordBotData.forgetMissing(event, settings().userId));
      return solvedThreads.onReconcile(event, post);
    }
    if (event.type === 'delete') return onDelete(event.ids, post);
    if (event.type === 'edit') await onEdit(event);
    if (event.type === 'threadDelete') {
      goneThreads.add(event.id);
      saved.onErased(DiscordBotData.forgetThread(event.id, settings().userId));
    }
    if (event.type === 'sources') {
      unseenSources = DiscordSavedAnswer.unloggedSources();
      await checkSources(post);
    }
    // Offline, the log may lack the newest posts.
    if (event.type === 'hour') {
      gone.clear();
      goneThreads.clear();
    }
    if (event.type === 'hour' && liveSince !== null) {
      await checkSources(post);
      saved.expire();
      await saved.judgeDue(post);
      await staff.syncAll(post);
    }

    return [];
  };

  return {
    /**
     * The gateway is live as of `at`, as the bot account `id`. `fetch` is `({ channelId, messageId })` → the
     * message's `{ images, moreImages }`, or null when Discord will never return it; it throws on an error that may pass.
     * `fetchThread` is `(threadId)` → its `thread` event, and throws when Discord does not return it. `roleId` is
     * `()` → the id of the role Discord gave the bot, or null. `fetchMark` is `({ channelId, messageId })` → whether
     * the bot's ✅ is on the message now. `guildId` is `()` → the id of the Discord server, or null. `fetchSource` is
     * `({ channelId, messageId })` → the message as an `edit` event, or null when it or its channel is gone from Discord;
     * it throws on any other error.
     */
    connected: ({
      id, at, fetch = null, fetchThread: readThread = null, fetchMark = null, fetchSource: readSource = null, roleId = () => null,
      guildId: readGuildId = () => null
    }) => {
      selfId = id;
      liveSince = at;
      fetchImages = fetch;
      fetchThread = readThread;
      fetchSource = readSource;
      solvedThreads.connected(fetchMark);
      selfRoleId = roleId;
      guildId = readGuildId;
    },

    /** The gateway dropped. A resume replays missed events before it reports, so nothing is answered until `connected`. */
    disconnected: () => {
      liveSince = null;
    },

    /** Rebuild the note timers from stored rows, at start. */
    restoreNotes: () => notes.restore(),

    /** `(model)` loads a first query model at start, for the stored pack's model. */
    openModel: modelChange.open,

    /** `(model)` keeps the query model and the past answers' vectors on the loaded pack's model. Call it after each sync. */
    followModel: modelChange.follow,

    /** At start and hourly: read the images past answers owe, then check the questions no check read yet. */
    screenPastAnswers: () => screenPastAnswers({ owedReads: true }),

    /** Drop the note timers, at shutdown. */
    stop: () => notes.stop(),

    /**
     * @param {Object} event - A normalized event
     * @param {Function} [post] - `(actions)` performs the actions. The player's next message and the thread's wait for it,
     *   so they see the thread and the posts it made. Without it, the staff posts wait
     * @returns {Promise<Object[]>} The actions to perform, or the ones `post` performed
     */
    handle: async (event, post = null) => {
      try {
        return await onEvent(event, post ?? (async () => {}));
      } finally {
        if (event.type === 'message') touchDecided(event);
        if (post) await staff.flush(post);
      }
    }
  };
};

/**
 * Perform a core's actions through a Discord port.
 *
 * Every post may ping only the user the action names, and the player when the action says so. A reply that cannot
 * go in its thread is posted in the channel, on the message. A hand-off or a decline marks its thread. An answer's
 * last part carries its rating buttons, and that post stands for the whole answer in the ratings and the sources.
 * The last part of any post in a thread carries Mark solved, and the post that had it before loses it. A post to a
 * player who ran `/forget-me` while it was on its way stores nothing about them.
 *
 * @param {Object[]} actions - From `handle`
 * @param {Object} port
 * @param {Function} port.reply - `({ channelId, messageId, content, allowedMentions, components })` → the posted message id
 * @param {Function} port.send - `({ channelId, content, allowedMentions, components })` → the posted message id
 * @param {Function} [port.openThread] - `({ channelId, messageId, name, autoArchiveMinutes })` starts a thread on a
 *   message, and returns when the message has one already
 * @param {Function} [port.react] - `({ channelId, messageId, emoji })` reacts to a message
 * @param {Function} [port.unreact] - `({ channelId, messageId, emoji })` removes the bot's own reaction
 * @param {Function} [port.editButtons] - `({ channelId, messageId, components })` sets the buttons of a post of the bot's
 * @param {Function} [port.edit] - `({ channelId, messageId, content, allowedMentions, components })` edits a post of the bot's
 * @param {Function} [port.remove] - `({ channelId, messageId })` deletes a post of the bot's
 * @param {Function} [port.respond] - `({ content })` answers the slash command or the press, in private
 * @param {Function} [port.update] - `({ components })` sets the pressed message's buttons, or only acknowledges the
 *   press when `components` is null
 * @param {Object} [options]
 * @param {string} [options.botId] - The bot account, which the #help log names as the author of each post; a
 *   reply action needs it
 * @param {Function} [options.now] - Returns the current Date
 * @param {Function} [options.log] - Receives error lines
 */
const perform = async (actions, port, { botId, now = () => new Date(), log = console.error } = {}) => {
  const unopened = new Set();
  const startedAt = now().toISOString();
  const isForgotten = (playerId) => DiscordBotData.isForgotten(playerId, startedAt);
  for (const action of actions) {
    if (action.type === 'commandReply') {
      await port.respond({ content: action.content });
      continue;
    }
    if (action.type === 'updateButtons') {
      try {
        await port.update({ components: action.components });
      } catch (error) {
        // The rating is stored, and the next press shows it.
        log(`Discord bot: could not update the buttons (${error.message}).`);
      }
      continue;
    }
    if (action.type === 'editButtons') {
      await editButtons(action, port, log);
      continue;
    }
    if (action.type === 'mark') {
      await placeMark(action, port, log);
      continue;
    }
    if (action.type === 'unmark') {
      await removeMark(action, port, log);
      continue;
    }
    if (action.type === 'staffPost') {
      await placeStaffPost(action, port, log);
      continue;
    }
    if (action.type === 'deleteStaffPost') {
      await deleteStaffPost(action, port, log);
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
        const asker = isForgotten(playerId) ? { askerId: null, title: null } : { askerId: playerId, title: name };
        DiscordThread.save({ threadId: messageId, ...asker, archived: false, createdAt: now().toISOString() });
      } catch (error) {
        log(`Discord bot: could not open a thread, so the reply goes in the channel (${error.message}).`);
        unopened.add(messageId);
      }
      continue;
    }
    if (action.type !== 'reply') continue;
    const allowedMentions = {
      parse: [], users: [action.pingPlayer ? action.playerId : null, action.mentionUserId].filter(Boolean), repliedUser: false
    };
    let threadId = unopened.has(action.threadId) ? null : action.threadId;
    for (const [index, content] of action.parts.entries()) {
      const isLast = index === action.parts.length - 1;
      const isRated = action.kind === 'answer' && isLast;
      /** The state Mark solved shows on this part, or null for a part without the button. */
      const solvedIn = (channelId) => (isLast ? DiscordThread.get(channelId)?.solved ?? null : null);
      const bodyIn = (solved) => {
        const components = postButtons({ ratings: isRated ? { up: 0, down: 0 } : null, solved });

        return { content, allowedMentions, ...(components.length > 0 ? { components } : {}) };
      };
      let posted = null;
      let solved = solvedIn(threadId ?? action.channelId);
      if (index === 0 && threadId !== null) {
        try {
          // Discord takes no reply reference across channels.
          posted = await port.send({ channelId: threadId, ...bodyIn(solved) });
        } catch (error) {
          log(`Discord bot: could not post in a thread, so the reply goes in the channel (${error.message}).`);
          threadId = null;
          solved = solvedIn(action.channelId);
        }
      }
      posted ??= index === 0
        ? await port.reply({ channelId: action.channelId, messageId: action.messageId, ...bodyIn(solved) })
        : await port.send({ channelId: threadId ?? action.channelId, ...bodyIn(solved) });
      if (index === 0 && threadId !== null) {
        for (const messageId of action.joinIds ?? []) DiscordHelpLog.setThread(messageId, threadId);
      }
      const createdAt = now().toISOString();
      if (!isForgotten(action.playerId)) {
        DiscordReply.record({
          messageId: posted,
          channelId: threadId ?? action.channelId,
          playerMessageId: action.messageId,
          playerId: action.playerId,
          part: index + 1,
          createdAt,
          rated: isRated
        });
        DiscordHelpLog.record({
          messageId: posted,
          channelId: threadId ?? action.channelId,
          authorId: botId,
          content,
          replyTo: index === 0 && threadId === null ? action.messageId : null,
          createdAt
        });
        if (isRated && action.sources) DiscordAnswerSource.record(posted, action.sources);
      }
      if (solved !== null) await moveSolvedButton({ threadId: threadId ?? action.channelId, messageId: posted, solved }, port, log);
    }
    if (action.kind === 'handoff' || action.kind === 'decline') DiscordThread.markHandedOff(action.threadId ?? action.channelId);
  }
};

module.exports = { COMMAND, FORGET_COMMAND, IGNORE_COMMAND, createBotCore, perform };
