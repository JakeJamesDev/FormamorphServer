/**
 * How many listing comments one account may post per window.
 *
 * The busiest real account posted 7 in 10 minutes. Feedback replies are not counted here.
 */

const COMMENT_WINDOW_MS = 10 * 60 * 1000;
const COMMENT_LIMIT = 20;

module.exports = { COMMENT_WINDOW_MS, COMMENT_LIMIT };
