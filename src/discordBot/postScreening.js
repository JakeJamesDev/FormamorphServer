const DiscordHelpLog = require('../models/DiscordHelpLog');
const { hasReadings, hasSameReadings, isEmptyRow, shownTranscription } = require('./images');

/**
 * Post screening: what a model may read of the stored #help posts, and the checks that this needs.
 *
 * A post is of the user (`user`), of Morphie (`bot`), or of a player: `asker` and `member` in a thread, `player` where
 * no thread is known. The stored verdict of a post is `clean`, `explicit`, `failed`, or null for no check yet.
 */

/** How many billed checks with no usable verdict give a post up. */
const MAX_SCREEN_FAILURES = 3;

/** Whether a post is a player's, so a check must read it before another model does. */
const isPlayers = ({ role }) => role !== 'user' && role !== 'bot';

/** What the stored verdict makes of a post: `read`, `hidden`, or `open` while a check can still make it readable. */
const standingOf = (row) => {
  if (row.role === 'bot') return 'read';
  if (row.screen === 'explicit') return 'hidden';
  // A post that holds nothing has nothing to check, also when the live check of it failed.
  if (!isPlayers(row) || row.screen === 'clean' || isEmptyRow(row)) return 'read';

  return row.screen === 'failed' && row.screenFailures >= MAX_SCREEN_FAILURES ? 'hidden' : 'open';
};

/** Whether a model may read a stored post now. */
const mayRead = (row) => standingOf(row) === 'read';

/** Whether a stored post carries the explicit mark. */
const isMarkedExplicit = (row) => row.screen === 'explicit';

/** A row as the models get it, or null for an empty one. Images no read stored count as not read. */
const asShown = ({ messageId, role, content, transcription, imageCount }) => {
  const shown = { messageId, role, content, transcription: shownTranscription({ transcription, imageCount }) };

  return isEmptyRow(shown) && !(shown.transcription?.notRead > 0) ? null : shown;
};

/** Whether a post counts among the newest ones that go to a model: it holds something, and a model may read it now or after a check. */
const takesPlace = (row) => standingOf(row) !== 'hidden' && asShown(row) !== null;

/** Whether an edit leaves a verdict standing. Only new text or the removal of the last image takes an explicit one. */
const survivesEdit = (before, after) => {
  const hadImages = before.imageCount > 0 || hasReadings(before.transcription);
  if (before.content !== after.content || (hadImages && after.imageCount === 0)) return false;

  return before.screen === 'explicit' || hasSameReadings(before.transcription, after.transcription);
};

/**
 * @param {Object} deps
 * @param {Function} deps.settings - Returns the current `discord_bot` value
 * @param {Function} deps.checkPost - `(row, role)` makes the check of one stored post, read alone, and resolves to its result:
 *   `{ status: 'verdict', verdict }`; `unusable`, billed with no usable verdict; `error` from the API; or `refused` by the meter
 * @param {Function} deps.probe - The meter's `(roles)` → whether they may call now
 */
const createPostScreening = ({ settings, checkPost, probe }) => {
  /** The posts' rows as the log holds them now. A deleted one is gone. */
  const rowsOf = (posts) => posts.flatMap(({ messageId, role }) => {
    const row = DiscordHelpLog.get(messageId);

    return row ? [{ ...row, role }] : [];
  });

  const shownOf = (rows) => rows.map(asShown).filter(Boolean);

  /** The open posts to check. Without `retryFailed`, only the ones with no verdict. */
  const dueOf = (posts, retryFailed) => (
    rowsOf(posts).filter((row) => standingOf(row) === 'open' && (retryFailed || row.screen === null))
  );

  /**
   * Store the result of a check. A result for text or readings the post no longer holds is dropped.
   *
   * @param {string} messageId
   * @param {{ content: string, transcription: Object|null }} seen - What the check read of the post
   * @param {{ status: string, verdict?: { explicit: boolean } }} result - As `checkPost` gives it
   */
  const onChecked = (messageId, seen, { status, verdict }) => {
    if (status !== 'verdict' && status !== 'unusable') return;
    const row = DiscordHelpLog.get(messageId);
    if (!row || row.content !== seen.content || !hasSameReadings(row.transcription, seen.transcription)) return;
    if (status === 'unusable') {
      DiscordHelpLog.addScreenFailure(messageId);
      // Another check that ended first can have given a usable verdict.
      if (row.screen === null) DiscordHelpLog.setScreen(messageId, 'failed');
    } else if (verdict.explicit) DiscordHelpLog.setScreen(messageId, 'explicit');
    // The mark can come from an image, which a check of the text does not see.
    else if (row.screen !== 'explicit') DiscordHelpLog.setScreen(messageId, 'clean');
  };

  /** Check one open post and store the result, unless the meter refuses it now. */
  const checkOpen = async (row) => {
    if (!probe(['check'])) return { status: 'refused' };
    const result = await checkPost(row, row.role);
    onChecked(row.messageId, row, result);

    return result;
  };

  /** `checkOpen` for each due post, one after the other, as each is at its turn. A refusal ends the run. */
  const checkInTurn = async (posts, retryFailed) => {
    const results = [];
    for (const post of posts) {
      const [row] = dueOf([post], retryFailed);
      if (row) results.push(await checkOpen(row));
      if (results.at(-1)?.status === 'refused') break;
    }

    return results;
  };

  return {
    onChecked,

    /**
     * What a model may see of these posts now. Runs no check.
     *
     * @param {{ messageId: string, role: string }[]} posts
     * @param {Object} [options]
     * @param {boolean} [options.withUnchecked] - Whether a player's post with no verdict is shown too
     * @returns {{ messageId: string, role: string, content: string, transcription: { images: string[], notRead: number }|null }[]}
     */
    visible: (posts, { withUnchecked = false } = {}) => (
      shownOf(rowsOf(posts).filter((row) => mayRead(row) || (withUnchecked && row.screen === null)))
    ),

    /**
     * Check each open post once, then say what a model may see of the posts as they are by then.
     *
     * @param {{ messageId: string, role: string }[]} posts
     * @param {Object} [options]
     * @param {boolean} [options.inTurn] - Whether the checks run one after the other, so a pause or a delete stops the rest
     * @param {boolean} [options.retryFailed] - Whether a post whose check failed is checked again
     * @returns {Promise<{ posts: Object[], state: 'done'|'open'|'refused' }>} `posts` as `visible` gives them. `open` when a
     *   later try may still make a post readable, and `refused` when the meter stopped a check of one
     */
    screen: async (posts, { inTurn = false, retryFailed = true } = {}) => {
      const results = await (inTurn ? checkInTurn(posts, retryFailed) : Promise.all(dueOf(posts, retryFailed).map(checkOpen)));
      const rows = rowsOf(posts);
      const unfinished = results.some(({ status }) => status === 'refused') ? 'refused' : 'open';

      return {
        posts: shownOf(rows.filter(mayRead)),
        state: rows.some((row) => standingOf(row) === 'open') ? unfinished : 'done'
      };
    },

    /** Whether a post is marked explicit now. */
    isExplicit: (messageId) => {
      const row = DiscordHelpLog.get(messageId);

      return row !== undefined && isMarkedExplicit(row);
    },

    /** Whether no model will read a post as it is now: it is explicit, or given up. */
    isHidden: ({ messageId, role }) => rowsOf([{ messageId, role }]).some((row) => standingOf(row) === 'hidden'),

    /**
     * An image read found an image explicit. That marks a player's post, whatever its text is now. A post of the user keeps
     * its text, and the image counts as not read.
     *
     * @param {string} messageId
     * @returns {boolean} False when the post is gone, or already holds a Transcription, as after an edit removed its images
     */
    onExplicitImage: (messageId) => {
      const row = DiscordHelpLog.get(messageId);
      if (!row || row.transcription !== null) return false;
      if (row.authorId !== settings().userId) DiscordHelpLog.setScreen(messageId, 'explicit');

      return true;
    },

    /** Take an edit, as `DiscordHelpLog.edit` does, and drop a verdict and its count that the edit leaves without a base. */
    onEdit: (messageId, content, imageCount, reconcile) => (
      DiscordHelpLog.edit(messageId, content, imageCount, reconcile, survivesEdit)
    ),

    /** Store a new Transcription, unless the row holds one. No check has read it, so only an explicit verdict stays. */
    onTranscription: (messageId, transcription) => {
      const row = DiscordHelpLog.get(messageId);
      if (!row || row.transcription !== null) return;
      // Cleared first: a stop in between leaves the post unchecked, never clean with a reading that no check read.
      if (row.screen !== 'explicit') DiscordHelpLog.clearScreen(messageId);
      DiscordHelpLog.setTranscription(messageId, transcription);
    }
  };
};

module.exports = { asShown, createPostScreening, isMarkedExplicit, isPlayers, mayRead, takesPlace };
