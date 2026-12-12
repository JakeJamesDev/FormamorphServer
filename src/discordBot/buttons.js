/**
 * The buttons under the bot's answers, as Discord's API takes them. Each id holds only its action: the message it
 * sits on says the rest, so a button works after a restart.
 */

/** Discord's component types and button style. */
const ACTION_ROW = 1;
const BUTTON = 2;
const GRAY = 2;

/** The rating each button stores, by the button's action (Q23). */
const RATINGS = Object.freeze({ up: '👍', down: '👎' });

const button = (action, emoji, label) => ({
  type: BUTTON, style: GRAY, custom_id: action, emoji: { name: emoji }, ...(label ? { label } : {})
});

/**
 * An answer's button row: 👍 and 👎, each with its count. A count of zero shows only the emoji.
 *
 * @param {{ up: number, down: number }} counts
 * @returns {Object[]} Message components
 */
const answerButtons = (counts) => [{
  type: ACTION_ROW,
  components: Object.entries(RATINGS).map(([action, emoji]) => button(action, emoji, counts[action] > 0 ? String(counts[action]) : ''))
}];

module.exports = { RATINGS, answerButtons };
