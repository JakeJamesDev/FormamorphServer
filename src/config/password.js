/**
 * The one rule a password has to clear, wherever it is set.
 *
 * Two routes write passwords: change-password proves the old one, reset-password proves a mailed token.
 * They are meant to apply the same rule, and the only way that stays true is for there to be one rule to
 * apply — a number spelled in both places stops matching the first time either moves.
 */

const PASSWORD_MIN_LENGTH = 6;

/** Worded as the client already shows it, so tightening the rule updates the message with it. */
const PASSWORD_RULE = `New password must be at least ${PASSWORD_MIN_LENGTH} characters long`;

/** Change-password's refusal of a short new password. */
const NEW_PASSWORD_TOO_SHORT = {
  code: 'NEW_PASSWORD_TOO_SHORT',
  error: PASSWORD_RULE,
  params: { count: PASSWORD_MIN_LENGTH }
};

/** Registration's rule on the password. */
const PASSWORD_TOO_SHORT = {
  code: 'PASSWORD_TOO_SHORT',
  error: `Password must be at least ${PASSWORD_MIN_LENGTH} characters long`,
  params: { count: PASSWORD_MIN_LENGTH }
};

module.exports = { PASSWORD_MIN_LENGTH, PASSWORD_RULE, NEW_PASSWORD_TOO_SHORT, PASSWORD_TOO_SHORT };
