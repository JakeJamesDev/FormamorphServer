const User = require('../models/User');

/**
 * The one account a typed name signs in to, for sign-in and forgot password.
 *
 * The exact stored name wins, then the only unflagged account, then the only account. Anything else is
 * unclear and picks nobody.
 *
 * @param {*} typed - The name as the route read it
 * @returns {Object|null} The user row, or null
 */
const signInAccount = (typed) => {
  const rows = User.findAllForSignIn(typed);

  const exact = rows.find((row) => row.username === typed);
  if (exact) return exact;

  const unflagged = rows.filter((row) => !row.username_rename_required);
  if (unflagged.length === 1) return unflagged[0];

  return rows.length === 1 ? rows[0] : null;
};

module.exports = { signInAccount };
