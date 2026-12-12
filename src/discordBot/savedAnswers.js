const DiscordHelpLog = require('../models/DiscordHelpLog');
const DiscordReaction = require('../models/DiscordReaction');
const DiscordSavedAnswer = require('../models/DiscordSavedAnswer');
const DiscordThread = require('../models/DiscordThread');
const { DAY_MS, HOUR_MS } = require('../config/time');
const { RATINGS } = require('./buttons');
const { asShown, isAfter, isPlayers, isScreenedClean, questionOf, roleIn } = require('./conversations');
const { isEmptyRow } = require('./images');
const { SAVED_ANSWER_CHARS, SAVED_QUESTION_CHARS, SUMMARY_SCHEMA, SUMMARY_SYSTEM, summaryContent } = require('./persona');

/**
 * Saved answers (Q4, Q9 to Q11, Q16): the check model reads a thread, judges whether it is solved, and writes one
 * question and one answer. It runs a day after the last post, or at once when someone marks the thread solved.
 *
 * A solved thread the user posted in gives an answer in use, any other a draft. A 👍 from the asker or the user gives a
 * draft too, while nobody says that the problem is still there; it never marks the thread solved (Q22). The user's reopening rejects it, and only
 * the user, by a new post or by marking the thread solved, brings it back.
 *
 * In the staff channel the user approves or rejects an answer (Q15, Q20). After that, no player changes it.
 */

/** How many of a thread's posts a summary reads, beside the question. */
const SUMMARY_POSTS = 100;
const SUMMARY_MAX_TOKENS = 1500;
/** How often a summary waits for a check, an image read or a usable output before it goes on without. */
const MAX_TRIES = 3;

const newestOf = (side) => side.reduce((newest, { messageId }) => (isAfter(messageId, newest) ? messageId : newest), '0');

/**
 * @param {Object} deps
 * @param {Function} deps.settings - Returns the current `discord_bot` value
 * @param {{ complete: Function }} deps.model - The model adapter
 * @param {Function} deps.mayRead - `(config)` → whether a check may call the model now
 * @param {Function} deps.checkAlone - `(row, config, role)` checks one logged message
 * @param {Function} deps.readImagesOf - `(messageId)` reads a logged message's images; resolves to `read`, `none` or `failed`
 * @param {Function} deps.named - `(text)` → the text with the bot's mention as its name
 * @param {Function} deps.vectors - `(question, answer)` → their vectors
 * @param {Function} deps.record - `(modelId, result, price)` stores a summary call's usage
 * @param {Function} deps.setSolved - `(threadId, solved, post)` shows a judgment in Discord
 * @param {Function} deps.touch - `(threadId)` tells the staff channel that a saved answer may have changed
 * @param {Function} deps.now - Returns the current Date
 * @param {Function} deps.log - Receives error lines
 */
const createSavedAnswers = ({
  settings, model, mayRead, checkAlone, readImagesOf, named, vectors, record, setSolved, touch, now, log
}) => {
  /** How often someone marked each thread solved or reopened it, so a running summary knows of one meanwhile. */
  const presses = new Map();
  const pressesOf = (threadId) => presses.get(threadId) ?? 0;
  /** How often the user decided on each answer in the staff channel, so a running summary never overwrites it. */
  const decisions = new Map();
  const decisionsOf = (threadId) => decisions.get(threadId) ?? 0;
  const running = new Set();

  const sideOf = (threadId) => DiscordHelpLog.threadSide(threadId, settings().userId);

  const hasUserPostAfter = (side, id) => {
    const { userId } = settings();
    return side.some(({ messageId, authorId }) => authorId === userId && isAfter(messageId, id));
  };

  /** Whether the user's rejection of a thread stands: they posted nothing after it. */
  const isRejected = ({ rejectedId }, side) => rejectedId !== null && !hasUserPostAfter(side, rejectedId);

  /** Whether the user approved the saved answer and posted nothing that no judgment read, so no one else changes it (Q15). */
  const isApproved = ({ threadId, judgedId }, side) => {
    const saved = DiscordSavedAnswer.get(threadId);
    return saved?.decided === true && saved.state !== 'rejected' && !hasUserPostAfter(side, judgedId);
  };

  /** Give a saved answer the state a reopening took from it. Only the user takes a rejection back. */
  const restore = (saved, { byUser = false } = {}) => {
    if (!saved?.priorState || (!byUser && saved.state === 'rejected')) return;
    DiscordSavedAnswer.setState(saved.threadId, {
      state: saved.priorState, decidedPostId: saved.priorDecided ? newestOf(sideOf(saved.threadId)) : null
    });
  };

  /** Someone marked a thread solved. With nothing new to read, the saved answer is as it was before; else a summary is owed. */
  const onSolved = (threadId, { byUser }) => {
    presses.set(threadId, pressesOf(threadId) + 1);
    touch(threadId);
    if (byUser) DiscordThread.setJudgment(threadId, { rejectedId: null });
    const thread = DiscordThread.get(threadId);
    const side = sideOf(threadId);
    if (side.length === 0 || isRejected(thread, side)) return;
    const saved = DiscordSavedAnswer.get(threadId);
    // An approval they undo their rejection to comes back, whatever players posted since.
    if (byUser && saved?.priorDecided) restore(saved, { byUser });
    if (thread.writtenId !== null && !isAfter(newestOf(side), thread.writtenId)) {
      restore(DiscordSavedAnswer.get(threadId), { byUser });
      return;
    }
    if (!isApproved(thread, side)) DiscordThread.setJudgment(threadId, { summaryOwed: true });
  };

  /** Someone reopened a thread: the user rejects its answer, and the asker makes one the user did not decide a draft. */
  const onReopened = (threadId, { byUser }) => {
    presses.set(threadId, pressesOf(threadId) + 1);
    touch(threadId);
    const newestId = newestOf(sideOf(threadId));
    DiscordThread.setJudgment(threadId, { summaryOwed: false, ...(byUser ? { rejectedId: newestId } : {}) });
    DiscordSavedAnswer.setReopenedThread(threadId, false);
    const saved = DiscordSavedAnswer.get(threadId);
    if (!saved || (!byUser && (saved.decided || saved.state === 'rejected'))) return;
    const prior = saved.priorState
      ? { priorState: saved.priorState, priorDecided: saved.priorDecided }
      : { priorState: saved.state === 'rejected' ? null : saved.state, priorDecided: saved.decided };
    DiscordSavedAnswer.setState(threadId, { state: byUser ? 'rejected' : 'draft', decidedPostId: byUser ? newestId : null, ...prior });
  };

  /**
   * The user's ❌ in the staff channel: what their reopening does, and a running summary of the thread is dropped.
   * `reopensThread` is whether a ✅ that undoes it marks the thread solved again.
   */
  const onRejected = (threadId, { reopensThread }) => {
    decisions.set(threadId, decisionsOf(threadId) + 1);
    onReopened(threadId, { byUser: true });
    DiscordSavedAnswer.setReopenedThread(threadId, reopensThread);
  };

  /**
   * The user's ✅ in the staff channel: the answer is in use as it is. A post of theirs that no judgment read yet may
   * correct it, so that one is still judged; players' posts are not.
   */
  const onApproved = (threadId) => {
    decisions.set(threadId, decisionsOf(threadId) + 1);
    touch(threadId);
    const thread = DiscordThread.get(threadId);
    const side = sideOf(threadId);
    const newestId = newestOf(side);
    if (thread) {
      DiscordThread.setJudgment(threadId, { rejectedId: null, summaryOwed: thread.summaryOwed && hasUserPostAfter(side, thread.judgedId) });
    }
    DiscordSavedAnswer.setState(threadId, { state: 'in_use', decidedPostId: newestId });
    DiscordSavedAnswer.setReopenedThread(threadId, false);
  };

  /** The 👍 of the asker and the user on the bot's answers of a thread. */
  const likesOf = ({ threadId, askerId }) => (
    DiscordReaction.inThread({ threadId, emoji: RATINGS.up, userIds: [askerId, settings().userId] })
  );

  /** Whether the hourly run judges or summarizes a thread now. */
  const isDue = (thread) => {
    const at = now().getTime();
    if (thread.summaryAt !== null && at - Date.parse(thread.summaryAt) < HOUR_MS) return false;
    const { userId } = settings();
    const side = sideOf(thread.threadId);
    if (isApproved(thread, side)) return false;
    if (thread.summaryOwed) return true;
    if (side.length === 0 || isRejected(thread, side)) return false;
    if (at - Math.max(...side.map(({ createdAt }) => Date.parse(createdAt))) < DAY_MS) return false;
    const likes = likesOf(thread);
    if (likes.length === 0 && !side.some(({ authorId }) => authorId === userId)) return false;

    return isAfter(newestOf(side), thread.judgedId) || likes.some(({ createdAt }) => createdAt > (thread.judgedAt ?? ''));
  };

  /** Read what no image read or check read yet, until the gates close. Resolves to whether a read or a check failed. */
  const screen = async (posts) => {
    let failed = false;
    for (const { messageId, role } of posts) {
      if (role === 'bot') continue;
      const row = DiscordHelpLog.get(messageId);
      if (!row || (isPlayers({ role }) && row.screen === 'explicit')) continue;
      if (row.imageCount > 0 && row.transcription === null && await readImagesOf(messageId) === 'failed') failed = true;
      const read = DiscordHelpLog.get(messageId);
      if (!read || !isPlayers({ role }) || read.screen === 'clean' || read.screen === 'explicit' || isEmptyRow(read)) continue;
      const config = settings();
      if (!mayRead(config)) return failed;
      await checkAlone(read, config, role);
      if (!['clean', 'explicit'].includes(DiscordHelpLog.get(messageId)?.screen)) failed = true;
    }

    return failed;
  };

  /** Text with each mention as the role of who it names. */
  const withRoles = (text, askerId, userId) => named(text)
    .replace(/<@!?(\d+)>/g, (_, id) => (id === userId ? '@operator' : id === askerId ? '@asker' : '@member'))
    .replace(/<@&\d+>/g, '@role');

  /** The logged posts a summary may hold now, with what the model gets of each. */
  const readable = (posts, thread, userId) => {
    const { askerId } = thread;
    const liked = new Set(likesOf(thread).map(({ messageId }) => messageId));

    return posts.flatMap(({ messageId, role }) => {
      const row = DiscordHelpLog.get(messageId);
      const shown = row && asShown({ ...row, role });
      if (!shown || !isScreenedClean(shown)) return [];

      return [{ row, role, shown: { ...shown, content: withRoles(shown.content, askerId, userId), liked: liked.has(messageId) } }];
    });
  };

  /** The summary's output in its stored form, or null when it is not usable. */
  const parsed = (output) => {
    if (typeof output?.solved !== 'boolean' || typeof output.stillBroken !== 'boolean' || typeof output.question !== 'string' || typeof output.answer !== 'string') return null;
    const clean = (text, limit) => text.replace(/<@[!&]?\d+>/g, '').trim().slice(0, limit);

    return {
      solved: output.solved,
      stillBroken: output.stillBroken,
      question: clean(output.question, SAVED_QUESTION_CHARS),
      answer: clean(output.answer, SAVED_ANSWER_CHARS),
      sources: Array.isArray(output.sources) ? output.sources : []
    };
  };

  /** The posts an answer came from: those the model names and the question, or every post when it names none. */
  const sourcesOf = (numbers, posts, threadId) => {
    const cited = posts.filter((_, at) => numbers.includes(at + 1));

    return cited.length > 0 ? posts.filter((post) => cited.includes(post) || post.row.messageId === questionOf(threadId)) : posts;
  };

  /** The newest posts of a thread, its question first, without what no summary reads. */
  const postsOf = ({ threadId, askerId }, side, userId) => {
    const rows = side.map((row) => ({ ...row, role: roleIn(row, askerId, userId) }))
      .filter((row) => !(isPlayers(row) && row.screen === 'explicit') && (!isEmptyRow(row) || row.imageCount > 0));
    const asked = questionOf(threadId);

    return [...rows.filter(({ messageId }) => messageId === asked), ...rows.filter(({ messageId }) => messageId !== asked).slice(-SUMMARY_POSTS)];
  };

  /** Count a try that gave nothing, of the posts (`screenTries`) or of the output (`summaryTries`). Returns whether it was the last one. */
  const tryFailed = (threadId, counter) => {
    const tries = DiscordThread.get(threadId)[counter] + 1;
    DiscordThread.setJudgment(threadId, { [counter]: tries, summaryTriedAt: now().toISOString() });

    return tries >= MAX_TRIES;
  };

  /** What a finished summary leaves of the tries and the owed mark. A press meanwhile owes one only for a post this one did not read. */
  const settled = (threadId, { newestId, pressesBefore }) => ({
    summaryTriedAt: null,
    summaryTries: 0,
    screenTries: 0,
    summaryOwed: DiscordThread.get(threadId).summaryOwed && pressesOf(threadId) !== pressesBefore && isAfter(newestOf(sideOf(threadId)), newestId)
  });

  /**
   * Store what a summary said, as the thread is now: a press or a rejection that came while the model ran wins.
   *
   * @param {Object} thread - The thread as the summary began
   * @param {Object} summary - From `parsed`, with its `posts` and `embedded` vectors
   * @param {Object} run - `{ side, newestId, startedAt, pressesBefore, decisionsBefore, hasUserPost }`, as the summary began
   * @param {Function} post - Performs the actions
   */
  const apply = async ({ threadId, summaryOwed: wasForced }, summary, run, post) => {
    touch(threadId);
    const thread = DiscordThread.get(threadId);
    const isSolvedNow = thread.solved;
    const wasPressed = pressesOf(threadId) !== run.pressesBefore;
    const isSolved = wasForced || summary.solved || (wasPressed && isSolvedNow);
    const hasText = summary.question !== '' && summary.answer !== '';
    const saved = DiscordSavedAnswer.get(threadId);
    // The user's posts that this read came before their ✅, which stands on the new text too.
    const isApprovedAfter = saved?.decided === true && saved.state === 'in_use' && !hasUserPostAfter(run.side, saved.decidedPostId);
    const isLikedDraft = !isSolved && !saved && !summary.stillBroken && likesOf(thread).length > 0;
    DiscordThread.setJudgment(threadId, {
      judgedId: run.newestId, judgedAt: run.startedAt, writtenId: isSolved || isLikedDraft ? run.newestId : null, ...settled(threadId, run)
    });

    if ((isSolved || isLikedDraft) && hasText) {
      // A post of the user that came while the model ran is not in this text, and may reject it.
      const state = run.hasUserPost || isApprovedAfter ? 'in_use' : 'draft';
      // Not solved, or reopened while the model ran: marking it solved puts the answer in this state.
      const isHeld = !isApprovedAfter && (isLikedDraft || (wasPressed && !isSolvedNow));
      DiscordSavedAnswer.write({
        threadId, question: summary.question, answer: summary.answer, state: isHeld ? 'draft' : state, priorState: isHeld ? state : null,
        decidedPostId: isApprovedAfter ? saved.decidedPostId : null,
        usedUserPost: summary.posts.some(({ role }) => role === 'user'), posts: summary.posts.map(({ row }) => row),
        ...summary.embedded, at: now().toISOString()
      });
    } else if (saved && saved.state !== 'rejected' && !isApprovedAfter) {
      if (!isSolved) DiscordSavedAnswer.setState(threadId, { state: 'draft' });
      else if (!wasPressed || isSolvedNow) restore(saved);
    }
    if (!wasPressed && isSolved !== isSolvedNow) await setSolved(threadId, isSolved, post);
  };

  /** One summary call of a thread. Whatever stops it leaves the thread due or owed, for the next hourly run. */
  const summarize = async (threadId, post) => {
    const thread = DiscordThread.get(threadId);
    const { userId } = settings();
    const side = sideOf(threadId);
    const run = {
      side, newestId: newestOf(side), startedAt: now().toISOString(), pressesBefore: pressesOf(threadId), decisionsBefore: decisionsOf(threadId),
      hasUserPost: side.some(({ authorId }) => authorId === userId)
    };
    const posts = postsOf(thread, side, userId);
    /** Nothing to save until new posts come. */
    const giveUp = () => DiscordThread.setJudgment(threadId, {
      judgedId: run.newestId, judgedAt: run.startedAt, writtenId: run.newestId, ...settled(threadId, run)
    });

    const isIncomplete = await screen(posts);
    const config = settings();
    if (!mayRead(config) || !DiscordThread.get(threadId)) return;
    if (isIncomplete && !tryFailed(threadId, 'screenTries')) return;
    const read = readable(posts, thread, userId);
    if (read.length === 0) {
      giveUp();
      return;
    }

    const modelId = config.models.check;
    let result;
    try {
      result = await model.complete({
        model: modelId,
        system: SUMMARY_SYSTEM,
        messages: [{ role: 'user', content: summaryContent(read.map(({ shown }) => shown)) }],
        schema: SUMMARY_SCHEMA,
        maxTokens: SUMMARY_MAX_TOKENS,
        thinking: { type: 'disabled' }
      });
    } catch (error) {
      log(`Discord bot: a thread summary failed (${error.message}).`);
      if (DiscordThread.get(threadId)) DiscordThread.setJudgment(threadId, { summaryTriedAt: now().toISOString() });
      return;
    }
    record(modelId, result, config.prices[modelId]);
    if (!DiscordThread.get(threadId)) return;
    const output = parsed(result.output);
    if (!output) {
      log(`Discord bot: a thread summary returned nothing usable (${result.stopReason ?? 'no stop reason'}).`);
      if (tryFailed(threadId, 'summaryTries')) giveUp();
      return;
    }
    DiscordThread.setJudgment(threadId, { summaryAt: now().toISOString() });
    const embedded = await vectors(output.question, output.answer);

    const current = DiscordThread.get(threadId);
    if (!current || isRejected(current, sideOf(threadId)) || decisionsOf(threadId) !== run.decisionsBefore) return;
    // Written from text that an edit or a delete took back.
    const isOutdated = read.some(({ row }) => {
      const stored = DiscordHelpLog.get(row.messageId);
      return stored?.content !== row.content || JSON.stringify(stored.transcription) !== JSON.stringify(row.transcription);
    });
    if (isOutdated) return;
    await apply(thread, { ...output, embedded, posts: sourcesOf(output.sources, read, threadId) }, run, post);
  };

  const runOnce = async (threadId, post) => {
    if (running.has(threadId)) return;
    running.add(threadId);
    try {
      await summarize(threadId, post);
    } finally {
      running.delete(threadId);
    }
  };

  /**
   * A row made again for a thread whose saved answer outlived it: what the answer was written from and the user's
   * decision on it are no news.
   */
  const onThreadKnownAgain = (threadId) => {
    const saved = DiscordSavedAnswer.get(threadId);
    if (!saved) return;
    const readId = newestOf(sideOf(threadId).filter(({ createdAt }) => createdAt <= saved.updatedAt));
    const judgedId = isAfter(readId, saved.decidedPostId) ? readId : saved.decidedPostId ?? readId;
    DiscordThread.setJudgment(threadId, {
      judgedId, writtenId: judgedId, rejectedId: saved.decided && saved.state === 'rejected' ? saved.decidedPostId : null
    });
  };

  return {
    onThreadKnownAgain,
    onSolved,
    onReopened,
    onRejected,
    onApproved,

    /** The summary a press just asked for. One that failed before, or within an hour of the last, waits for the hourly run. */
    writeOwed: async (threadId, post) => {
      const thread = DiscordThread.get(threadId);
      if (!thread?.summaryOwed || thread.summaryTriedAt !== null || !isDue(thread)) return;
      await runOnce(threadId, post);
    },

    /** The hourly run: judge each thread that went quiet a day ago, and write what is owed, oldest thread first. */
    judgeDue: async (post) => {
      for (const threadId of DiscordThread.ids()) {
        const thread = DiscordThread.get(threadId);
        if (thread && isDue(thread)) await runOnce(threadId, post);
      }
    }
  };
};

module.exports = { createSavedAnswers };
