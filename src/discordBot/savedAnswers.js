const DiscordBotData = require('../models/DiscordBotData');
const DiscordHelpLog = require('../models/DiscordHelpLog');
const DiscordReaction = require('../models/DiscordReaction');
const DiscordSavedAnswer = require('../models/DiscordSavedAnswer');
const DiscordStaffPost = require('../models/DiscordStaffPost');
const DiscordThread = require('../models/DiscordThread');
const { DAY_MS, HOUR_MS } = require('../config/time');
const { RATINGS } = require('./buttons');
const {
  holdsSomething, isAfter, leftOutPosts, newestOf, questionOf, saysSomething, storedLeftOutPosts, summaryPosts
} = require('./conversations');
const { SAVED_ANSWER_CHARS, SAVED_QUESTION_CHARS, SUMMARY_SCHEMA, SUMMARY_SYSTEM, summaryContent } = require('./persona');
const { mayRead, takesPlace } = require('./postScreening');

/**
 * Saved answers (Q4, Q9 to Q11, Q16): the check model reads a thread, judges whether it is solved, and writes one
 * question and one answer. It runs a day after the last post, or at once when someone marks the thread solved.
 *
 * A solved thread gives an answer in use when the summary read a post of the user and left out none, else a draft.
 * A 👍 from the asker or the user gives a draft too, while nobody says that the problem is still there; it never marks
 * the thread solved or open (Q22). The user's reopening rejects it, and only the user, by a new post or by marking the
 * thread solved, brings it back.
 *
 * In the staff channel the user approves or rejects an answer (Q15, Q20). After that, no player's post changes it.
 *
 * An edit of a source, or of a post of the user that was left out, clears the text at once, and the hourly run writes it
 * again without a verdict (Q18). A deleted source takes the answer along.
 */

const SUMMARY_MAX_TOKENS = 1500;
/** How often a thread's image reads or its summary call may fail: then the summary goes on without the images, or gives up. */
const MAX_TRIES = 3;
/** A thread's tries as they start over. */
const NO_TRIES = Object.freeze({ summaryTriedAt: null, summaryTries: 0, screenTries: 0 });

/**
 * @param {Object} deps
 * @param {Function} deps.settings - Returns the current `discord_bot` value
 * @param {ReturnType<import('./meter').createMeter>} deps.meter - Makes each model call
 * @param {ReturnType<import('./postScreening').createPostScreening>} deps.screening - Says what a summary may read
 * @param {Function} deps.readImagesOf - `(messageId)` reads a logged message's images; resolves to `read`, `none`, `gated` or `failed`
 * @param {Function} deps.named - `(text)` → the text with the bot's mention as its name
 * @param {Function} deps.vectors - `(question, answer)` → their vectors
 * @param {Function} deps.setSolved - `(threadId, solved, post)` shows a judgment in Discord
 * @param {Function} deps.touch - `(threadId)` tells the staff channel that a saved answer may have changed
 * @param {Function} deps.learnThread - `(threadId)` stores a thread whose row is gone, from Discord
 * @param {Function} deps.now - Returns the current Date
 * @param {Function} deps.log - Receives error lines
 */
const createSavedAnswers = ({
  settings, meter, screening, readImagesOf, named, vectors, setSolved, touch, learnThread, now, log
}) => {
  /** How often someone marked each thread solved or reopened it, so a running summary knows of one meanwhile. */
  const presses = new Map();
  const pressesOf = (threadId) => presses.get(threadId) ?? 0;
  /**
   * How often a decision of the user in the staff channel, a delete or an edit overruled each thread's summary, so a
   * running one never stores its result.
   */
  const overrules = new Map();
  const overrulesOf = (threadId) => overrules.get(threadId) ?? 0;
  const overrule = (threadId) => overrules.set(threadId, overrulesOf(threadId) + 1);
  const running = new Set();

  const setState = (threadId, next) => DiscordSavedAnswer.setState(threadId, { ...next, at: now().toISOString() });

  const sideOf = (threadId) => DiscordHelpLog.threadSide(threadId, settings().userId);

  const hasUserPostAfter = (side, id, matches = () => true) => {
    const { userId } = settings();
    return side.some((row) => row.authorId === userId && isAfter(row.messageId, id) && matches(row));
  };

  /** Whether the user posted text or an image after a post. */
  const hasUserContentAfter = (side, id) => hasUserPostAfter(side, id, (row) => holdsSomething(row, named));

  /** Whether the user posted something a summary can read after a post. */
  const hasReadableUserPostAfter = (side, id) => (
    hasUserPostAfter(side, id, (row) => mayRead({ ...row, role: 'user' }) && saysSomething(row, named))
  );

  /** Whether the user's rejection of a thread stands: they posted nothing after it. */
  const isRejected = ({ rejectedId }, side) => rejectedId !== null && !hasUserPostAfter(side, rejectedId);

  /** Whether the user approved the saved answer and posted nothing that no judgment read, so no one else changes it (Q15). */
  const isApproved = ({ threadId, judgedId }, side) => {
    const saved = DiscordSavedAnswer.get(threadId);
    return saved?.decided === true && saved.state !== 'rejected' && !hasUserContentAfter(side, judgedId);
  };

  /**
   * Whether a post of the user is left out, so taking back a rejection gives a draft. For a rejected answer only the
   * posts after the rejection count: `decidedPostId` is that point, and the older ones are in its prior state.
   */
  const hasUncoveredLeftOut = (saved) => storedLeftOutPosts(saved.threadId, { userId: settings().userId, named, saved })
    .some(({ messageId }) => saved.state !== 'rejected' || isAfter(messageId, saved.decidedPostId));

  /** Give a saved answer the state a reopening took from it. Only the user takes a rejection back. */
  const restore = (saved, { byUser = false } = {}) => {
    if (!saved?.priorState || (!byUser && saved.state === 'rejected')) return;
    setState(saved.threadId, {
      state: saved.priorState, decidedPostId: saved.priorDecided ? newestOf(sideOf(saved.threadId)) : null
    });
  };

  /** A post of the user was left out: the answer is a draft, and marking it solved does not put it back in use. */
  const demote = (threadId) => {
    const saved = DiscordSavedAnswer.get(threadId);
    if (!saved || saved.state === 'rejected' || (saved.state !== 'in_use' && saved.priorState !== 'in_use')) return;
    setState(threadId, { state: 'draft', priorState: saved.priorState && 'draft' });
  };

  /**
   * Someone marked a thread solved. With nothing new to read, the saved answer is as it was before, or a draft when the
   * user takes a rejection back over a left-out post; else a summary is owed.
   */
  const onSolved = (threadId, { byUser }) => {
    presses.set(threadId, pressesOf(threadId) + 1);
    touch(threadId);
    if (byUser) DiscordThread.setJudgment(threadId, { rejectedId: null });
    const thread = DiscordThread.get(threadId);
    const side = sideOf(threadId);
    if (side.length === 0 || isRejected(thread, side)) return;
    const saved = DiscordSavedAnswer.get(threadId);
    // A left-out post may correct the old text, so then, as for a prior draft, the answer is a draft at once.
    const isDraftAgain = byUser && saved?.state === 'rejected' && (saved.priorState === 'draft' || hasUncoveredLeftOut(saved));
    if (isDraftAgain) setState(threadId, { state: 'draft' });
    // An approval they undo their rejection to comes back, whatever players posted since.
    const isApprovedAgain = !isDraftAgain && byUser && saved?.priorDecided === true;
    if (isApprovedAgain) restore(saved, { byUser });
    if (thread.writtenId !== null && !isAfter(newestOf(side), thread.writtenId)) {
      restore(DiscordSavedAnswer.get(threadId), { byUser });
      return;
    }
    // What their ✅ covered and no summary can read asks for none.
    if (isApprovedAgain && !hasReadableUserPostAfter(side, thread.judgedId)) return;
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
    let prior = saved.priorState
      ? { priorState: saved.priorState, priorDecided: saved.priorDecided }
      : { priorState: saved.state === 'rejected' ? null : saved.state, priorDecided: saved.decided };
    // Asked before the rejection moves the point that says which posts count.
    if (byUser && prior.priorState && hasUncoveredLeftOut(saved)) prior = { priorState: 'draft', priorDecided: false };
    setState(threadId, { state: byUser ? 'rejected' : 'draft', decidedPostId: byUser ? newestId : null, ...prior });
  };

  /**
   * The user's ❌ in the staff channel: what their reopening does, and a running summary of the thread is dropped.
   * `reopensThread` is whether a ✅ that undoes it marks the thread solved again.
   */
  const onRejected = (threadId, { reopensThread }) => {
    overrule(threadId);
    onReopened(threadId, { byUser: true });
    DiscordSavedAnswer.setReopenedThread(threadId, reopensThread);
  };

  /**
   * The user's ✅ in the staff channel: the answer is in use as it is. A post of theirs that no judgment read yet may
   * correct it, so that one is still judged; players' posts are not.
   */
  const onApproved = (threadId) => {
    overrule(threadId);
    touch(threadId);
    const thread = DiscordThread.get(threadId);
    const side = sideOf(threadId);
    const newestId = newestOf(side);
    if (thread) {
      DiscordThread.setJudgment(threadId, { rejectedId: null, summaryOwed: thread.summaryOwed && hasUserContentAfter(side, thread.judgedId) });
    }
    setState(threadId, { state: 'in_use', decidedPostId: newestId });
    DiscordSavedAnswer.setReopenedThread(threadId, false);
  };

  /** Saved answers were deleted: their staff posts go, and no running summary brings one back. */
  const onErased = (threadIds) => {
    for (const threadId of threadIds) {
      overrule(threadId);
      touch(threadId);
    }
  };

  /**
   * A source was edited (Q18): the text goes at once, until the hourly run writes it again. After the user's edit the
   * answer has the state it had. After a player's it is a draft, or stays rejected, until the user posts or presses ✅.
   */
  const onEdited = (threadId, { byUser }) => {
    overrule(threadId);
    touch(threadId);
    DiscordStaffPost.setMustClear(threadId);
    DiscordSavedAnswer.clearText(threadId);
    DiscordThread.setJudgment(threadId, NO_TRIES);
    if (byUser) return;
    const saved = DiscordSavedAnswer.get(threadId);
    DiscordSavedAnswer.setEdited(threadId, newestOf(sideOf(threadId)));
    if (saved.state === 'rejected') {
      setState(threadId, { state: 'rejected', decidedPostId: saved.decidedPostId, priorState: saved.priorState && 'draft' });
    } else {
      setState(threadId, { state: 'draft' });
    }
  };

  /** The thread with a saved answer that a logged post is in, or null. */
  const answeredThreadOf = (messageId) => {
    const row = DiscordHelpLog.get(messageId);
    if (!row) return null;
    // A channel reply from before the thread existed belongs to it through the message it replies to.
    const candidates = [row.channelId, DiscordThread.ofMessage(messageId), row.replyTo && DiscordThread.ofMessage(row.replyTo)];

    return candidates.find((threadId) => threadId && DiscordSavedAnswer.get(threadId)) ?? null;
  };

  /**
   * Whether a judgment covered a post of the user and left it out, so an edit of it starts a Rewrite. Ask before the
   * log stores the edit, which clears the post's verdict.
   */
  const judgedLeftOut = (threadId, messageId) => {
    const { userId } = settings();
    const saved = DiscordSavedAnswer.get(threadId);
    const thread = DiscordThread.get(threadId);
    // With no row, the judgments covered what was there when the text was written.
    const isCovered = thread ? !isAfter(messageId, thread.judgedId) : DiscordHelpLog.get(messageId).createdAt <= saved.updatedAt;

    return isCovered && storedLeftOutPosts(threadId, { userId, named, saved }).some((post) => post.messageId === messageId);
  };

  /** What is older than this ISO instant is past retention. */
  const retentionStart = () => new Date(now().getTime() - settings().retentionDays * DAY_MS).toISOString();

  /** The 👍 of the asker and the user on the bot's answers of a thread. */
  const likesOf = ({ threadId, askerId }) => (
    DiscordReaction.inThread({ threadId, emoji: RATINGS.up, userIds: [askerId, settings().userId] })
  );

  /** Whether the hourly run judges or summarizes a thread now. */
  const isDue = (thread) => {
    const at = now().getTime();
    if (thread.summaryAt !== null && at - Date.parse(thread.summaryAt) < HOUR_MS) return false;
    if (DiscordSavedAnswer.get(thread.threadId)?.rewriting) return true;
    const { userId } = settings();
    const side = sideOf(thread.threadId);
    if (isApproved(thread, side)) return false;
    if (thread.summaryOwed) return true;
    if (side.length === 0 || isRejected(thread, side)) return false;
    if (thread.erasedId !== null && !hasUserPostAfter(side, thread.erasedId)) return false;
    if (at - Math.max(...side.map(({ createdAt }) => Date.parse(createdAt))) < DAY_MS) return false;
    const likes = likesOf(thread);
    if (likes.length === 0 && !side.some(({ authorId }) => authorId === userId)) return false;

    return isAfter(newestOf(side), thread.judgedId) || likes.some(({ createdAt }) => createdAt > (thread.judgedAt ?? ''));
  };

  /** Read the images no read stored yet. Resolves to `gated` when a read was refused, `failed` when one failed, or `complete`. */
  const readImagesIn = async (posts) => {
    let failed = false;
    for (const { messageId, role } of posts) {
      const row = DiscordHelpLog.get(messageId);
      if (!row || !(row.imageCount > 0) || row.transcription !== null || !takesPlace({ ...row, role })) continue;
      const result = await readImagesOf(messageId);
      if (result === 'gated') return 'gated';
      if (result === 'failed') failed = true;
    }

    return failed ? 'failed' : 'complete';
  };

  /**
   * Read the images and run the checks a summary needs. A post that a check hides frees its place for an older one, which
   * then gets its own turn.
   *
   * @param {Function} postsNow - Returns the posts the summary may hold now, from `summaryPosts`
   * @param {{ readsImages: boolean }} options
   * @returns {Promise<{ posts: Object[], state: 'done'|'open'|'refused', imageFailed: boolean }>} As Post screening's
   *   `screen` gives it, and whether an image read failed
   */
  const readPosts = async (postsNow, { readsImages }) => {
    const known = new Set();
    let imageFailed = false;
    for (;;) {
      const posts = postsNow();
      const added = posts.filter(({ messageId }) => !known.has(messageId));
      for (const { messageId } of added) known.add(messageId);
      const images = readsImages ? await readImagesIn(added) : 'complete';
      if (images === 'gated') return { posts: [], state: 'refused', imageFailed };
      imageFailed ||= images === 'failed';
      const screened = await screening.screen(posts, { inTurn: true });
      if (screened.state !== 'done' || postsNow().every(({ messageId }) => known.has(messageId))) return { ...screened, imageFailed };
    }
  };

  /** Text with each mention as the role of who it names. */
  const withRoles = (text, askerId, userId) => named(text)
    .replace(/<@!?(\d+)>/g, (_, id) => (id === userId ? '@operator' : id === askerId ? '@asker' : '@member'))
    .replace(/<@&\d+>/g, '@role');

  /** Posts from Post screening as the model gets them. */
  const forModel = (posts, thread, userId) => {
    const liked = new Set(likesOf(thread).map(({ messageId }) => messageId));

    return posts.map((post) => ({ ...post, content: withRoles(post.content, thread.askerId, userId), liked: liked.has(post.messageId) }));
  };

  /** Whether a thread's posts can say that it is solved: the user posted, or the asker did after someone else's post (Q22). */
  const hasSolvingWords = (posts) => {
    const answeredAt = posts.findIndex(({ role }) => role !== 'asker');
    return posts.some(({ role }, at) => role === 'user' || (role === 'asker' && answeredAt !== -1 && at > answeredAt));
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

    return cited.length > 0 ? posts.filter((post) => cited.includes(post) || post.messageId === questionOf(threadId)) : posts;
  };

  /** Count a try that gave nothing, of the image reads (`screenTries`) or of the output (`summaryTries`). Returns whether it was the last one. */
  const tryFailed = (threadId, counter) => {
    const tries = DiscordThread.get(threadId)[counter] + 1;
    DiscordThread.setJudgment(threadId, { [counter]: tries, summaryTriedAt: now().toISOString() });

    return tries >= MAX_TRIES;
  };

  /** What a finished summary leaves of the tries and the owed mark. A press meanwhile owes one only for a post this one did not read. */
  const settled = (threadId, { newestId, pressesBefore }) => ({
    ...NO_TRIES,
    summaryOwed: DiscordThread.get(threadId).summaryOwed && pressesOf(threadId) !== pressesBefore && isAfter(newestOf(sideOf(threadId)), newestId)
  });

  /** What a summary wrote, as `DiscordSavedAnswer` stores it. */
  const written = ({ question, answer, posts, embedded }) => ({
    question, answer, usedUserPost: posts.some(({ role }) => role === 'user'),
    posts: posts.map(({ messageId }) => DiscordHelpLog.get(messageId)), ...embedded, at: now().toISOString()
  });

  /**
   * Store what a summary said, as the thread is now: a press or a rejection that came while the model ran wins.
   *
   * @param {Object} thread - The thread as the summary began
   * @param {Object} summary - From `parsed`, with its `posts` and `embedded` vectors
   * @param {Object} run - `{ side, newestId, startedAt, pressesBefore, overrulesBefore, editedId }` as the summary began, and
   *   `{ hasUserPost, isLeftOut, hasWords }` of what it read: whether it read a post of the user that can put the answer in
   *   use, whether it left one of theirs out, and `hasSolvingWords`
   * @param {Function} post - Performs the actions
   */
  const apply = async ({ threadId, summaryOwed: wasForced }, summary, run, post) => {
    touch(threadId);
    const thread = DiscordThread.get(threadId);
    const isSolvedNow = thread.solved;
    const wasPressed = pressesOf(threadId) !== run.pressesBefore;
    // With no new post, a 👍 caused this judgment, and the thread stays solved.
    const staysSolved = isSolvedNow && (wasPressed || !isAfter(run.newestId, thread.judgedId));
    const isSolved = wasForced || (summary.solved && (run.hasWords || isSolvedNow)) || staysSolved;
    const hasText = summary.question !== '' && summary.answer !== '';
    const saved = DiscordSavedAnswer.get(threadId);
    // The user's posts that this read came before their ✅, which stands on the new text too.
    const isApprovedAfter = saved?.decided === true && saved.state === 'in_use' && !hasUserContentAfter(run.side, saved.decidedPostId);
    const isLikedDraft = !isSolved && !saved && !summary.stillBroken && likesOf(thread).length > 0;
    DiscordThread.setJudgment(threadId, {
      judgedId: run.newestId, judgedAt: run.startedAt, writtenId: isSolved || isLikedDraft ? run.newestId : null, ...settled(threadId, run)
    });

    if ((isSolved || isLikedDraft) && hasText) {
      // A post of the user that came while the model ran is not in this text, and may reject it.
      const state = isApprovedAfter || (run.hasUserPost && !run.isLeftOut) ? 'in_use' : 'draft';
      // Not solved, or reopened while the model ran: marking it solved puts the answer in this state.
      const isHeld = !isApprovedAfter && (isLikedDraft || (wasPressed && !isSolvedNow));
      DiscordSavedAnswer.write({
        threadId, askerId: thread.askerId, editedId: run.editedId, state: isHeld ? 'draft' : state, priorState: isHeld ? state : null,
        decidedPostId: isApprovedAfter ? saved.decidedPostId : null, ...written(summary)
      });
      DiscordThread.setJudgment(threadId, { erasedId: null, editedId: null });
    } else if (saved && saved.state !== 'rejected' && !isApprovedAfter) {
      if (run.isLeftOut) demote(threadId);
      if (!isSolved) setState(threadId, { state: 'draft' });
      else if (!wasPressed || isSolvedNow) restore(DiscordSavedAnswer.get(threadId));
    }
    if (!wasPressed && isSolved !== isSolvedNow) await setSolved(threadId, isSolved, post);
  };

  /** Give an answer an edit cleared its new text. It is no judgment: the state stays, unless a post of the user was left out. */
  const applyRewrite = (threadId, summary, { isLeftOut }) => {
    touch(threadId);
    DiscordSavedAnswer.rewrite({ threadId, ...written(summary) });
    if (isLeftOut) demote(threadId);
    DiscordThread.setJudgment(threadId, NO_TRIES);
  };

  /** One summary call of a thread. Whatever stops it leaves the thread due or owed, for the next hourly run. */
  const summarize = async (threadId, post) => {
    const thread = DiscordThread.get(threadId);
    const { userId } = settings();
    const side = sideOf(threadId);
    const saved = DiscordSavedAnswer.get(threadId);
    const isRewrite = saved?.rewriting === true;
    const editedId = saved ? saved.editedId : thread.editedId;
    const run = {
      side, newestId: newestOf(side), startedAt: now().toISOString(), pressesBefore: pressesOf(threadId), overrulesBefore: overrulesOf(threadId),
      editedId
    };
    const sideAtStart = () => DiscordHelpLog.threadSide(threadId, userId).filter(({ messageId }) => !isAfter(messageId, run.newestId));

    const { posts: read, state, imageFailed } = await readPosts(
      () => summaryPosts(thread, sideAtStart(), userId), { readsImages: thread.screenTries < MAX_TRIES }
    );
    if (state === 'refused' || !DiscordThread.get(threadId)) return;
    if (state === 'open') {
      // The time of a try keeps another press from a new check. Only the hourly run tries again.
      if (imageFailed) tryFailed(threadId, 'screenTries');
      else DiscordThread.setJudgment(threadId, { summaryTriedAt: now().toISOString() });
      return;
    }
    if (!meter.probe(['summary'])) return;
    if (imageFailed && !tryFailed(threadId, 'screenTries')) return;

    const shown = forModel(read, thread, userId);
    const leftOut = leftOutPosts(thread, sideAtStart(), { userId, named, saved }).map(({ messageId }) => DiscordHelpLog.get(messageId));
    const isLeftOut = leftOut.length > 0;
    /** Whether a post this run read or left out is not as it was then, so the run says nothing of the thread as it is now. */
    const isOutdated = () => JSON.stringify(screening.visible(read)) !== JSON.stringify(read) || leftOut.some((row) => {
      const stored = DiscordHelpLog.get(row.messageId);
      return stored?.content !== row.content || JSON.stringify(stored.transcription) !== JSON.stringify(row.transcription);
    });
    /** Nothing to save until new posts come. An answer that waits for new text goes. */
    const giveUp = () => {
      if (overrulesOf(threadId) !== run.overrulesBefore || isOutdated()) return;
      if (isRewrite) {
        onErased(DiscordBotData.forgetSaved([threadId], userId));
        return;
      }
      if (isLeftOut) demote(threadId);
      DiscordThread.setJudgment(threadId, {
        judgedId: run.newestId, judgedAt: run.startedAt, writtenId: run.newestId, ...settled(threadId, run)
      });
    };

    if (read.length === 0) {
      giveUp();
      return;
    }
    const hasUserPost = read.some((post) => post.role === 'user' && isAfter(post.messageId, editedId) && saysSomething(post, named));

    const called = await meter.call({
      role: 'summary',
      subject: null,
      system: SUMMARY_SYSTEM,
      messages: [{ role: 'user', content: summaryContent(shown) }],
      schema: SUMMARY_SCHEMA,
      maxTokens: SUMMARY_MAX_TOKENS,
      thinking: { type: 'disabled' }
    });
    if (called.status === 'refused') return;
    if (called.status === 'failed') {
      if (DiscordThread.get(threadId)) DiscordThread.setJudgment(threadId, { summaryTriedAt: now().toISOString() });
      return;
    }
    const { result } = called;
    if (!DiscordThread.get(threadId)) return;
    const output = parsed(result.output);
    if (!output) {
      log(`Discord bot: a thread summary returned nothing usable (${result.stopReason ?? 'no stop reason'}).`);
      if (tryFailed(threadId, 'summaryTries')) giveUp();
      return;
    }
    DiscordThread.setJudgment(threadId, { summaryAt: now().toISOString() });
    if (isRewrite && (output.question === '' || output.answer === '')) {
      giveUp();
      return;
    }
    const embedded = await vectors(output.question, output.answer);

    const current = DiscordThread.get(threadId);
    if (!current || overrulesOf(threadId) !== run.overrulesBefore) return;
    if (!isRewrite && isRejected(current, sideOf(threadId))) return;
    if (isOutdated()) return;
    const summary = { ...output, embedded, posts: sourcesOf(output.sources, read, threadId) };
    if (isRewrite) applyRewrite(threadId, summary, { isLeftOut });
    else await apply(thread, summary, { ...run, hasUserPost, isLeftOut, hasWords: hasSolvingWords(read) }, post);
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
   * decision on it are no news. With no answer left, the user's posts that outlived retention give none.
   */
  const onThreadKnownAgain = (threadId) => {
    const saved = DiscordSavedAnswer.get(threadId);
    if (!saved) {
      const { userId } = settings();
      const expired = sideOf(threadId).filter(({ authorId, createdAt }) => authorId === userId && createdAt < retentionStart());
      if (expired.length > 0) DiscordThread.setJudgment(threadId, { erasedId: newestOf(expired) });
      return;
    }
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
    onErased,
    onEdited,
    answeredThreadOf,
    judgedLeftOut,

    /** The hourly run: delete the answers past retention (Q19). */
    expire: () => onErased(DiscordBotData.expireSaved({ before: retentionStart(), userId: settings().userId })),

    /** The summary a press just asked for. One that failed or waited before, or within an hour of the last, waits for the hourly run. */
    writeOwed: async (threadId, post) => {
      const thread = DiscordThread.get(threadId);
      if (!thread?.summaryOwed || thread.summaryTriedAt !== null || !isDue(thread)) return;
      await runOnce(threadId, post);
    },

    /** The hourly run: judge each thread that went quiet a day ago, and write what is owed or edited, oldest thread first. */
    judgeDue: async (post) => {
      for (const threadId of DiscordSavedAnswer.rewritingIds()) if (!DiscordThread.get(threadId)) await learnThread(threadId);
      for (const threadId of DiscordThread.ids()) {
        const thread = DiscordThread.get(threadId);
        if (thread && isDue(thread)) await runOnce(threadId, post);
      }
    }
  };
};

module.exports = { createSavedAnswers };
