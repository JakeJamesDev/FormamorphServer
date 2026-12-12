/**
 * The buttons under the bot's posts, as Discord's API takes them. Each id holds only its action: the message it
 * sits on says the rest, so a button works after a restart.
 */

/** Discord's component types and button styles. */
const ACTION_ROW = 1;
const BUTTON = 2;
const GRAY = 2;
const GREEN = 3;
const RED = 4;

/** The rating each button stores, by the button's action (Q23). */
const RATINGS = Object.freeze({ up: '👍', down: '👎' });

/** The bot's mark on a solved question, the emoji of the button, and the user's way to mark one (Q14, Q30). */
const SOLVED_EMOJI = '✅';

/** Whether a thread is solved after a press, by the button's action: a press on an outdated button still does what it says. */
const SOLVED_AFTER = Object.freeze({ solve: true, reopen: false });

/** Whether a staff post's button approves the saved answer or rejects it, by the button's action (Q20). */
const STAFF_DECISIONS = Object.freeze({ approve: true, reject: false });

const button = (action, emoji, label, style = GRAY) => ({
  type: BUTTON, style, custom_id: action, emoji: { name: emoji }, ...(label ? { label } : {})
});

/**
 * The button row of one of the bot's posts (Q28).
 *
 * @param {Object} post
 * @param {{ up: number, down: number }|null} post.ratings - An answer's counts, or null for a post nobody rates. A
 *   count of zero shows only the emoji
 * @param {boolean|null} post.solved - The state of the thread whose Mark solved the post carries, or null for none
 * @returns {Object[]} Message components, empty for a post without buttons
 */
const postButtons = ({ ratings, solved }) => {
  const components = [
    ...(ratings ? Object.entries(RATINGS).map(([action, emoji]) => button(action, emoji, ratings[action] > 0 ? String(ratings[action]) : '')) : []),
    ...(solved === null ? [] : [solved ? button('reopen', SOLVED_EMOJI, 'Solved', GREEN) : button('solve', SOLVED_EMOJI, 'Mark solved')])
  ];

  return components.length > 0 ? [{ type: ACTION_ROW, components }] : [];
};

/**
 * The two buttons of a staff post. Only the one of the user's decision has a color.
 *
 * @param {'approve'|'reject'|null} decision
 * @returns {Object[]} Message components
 */
const staffButtons = (decision) => [{
  type: ACTION_ROW,
  components: [
    button('approve', '✅', '', decision === 'approve' ? GREEN : GRAY),
    button('reject', '❌', '', decision === 'reject' ? RED : GRAY)
  ]
}];

module.exports = { RATINGS, SOLVED_AFTER, SOLVED_EMOJI, STAFF_DECISIONS, postButtons, staffButtons };
