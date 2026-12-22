const Event = require('../models/Event');
const World = require('../models/World');

const refused = (code, error) => ({ status: 409, body: { success: false, code, error } });

/**
 * Decide whether a publish may carry the contest entry it asked for.
 *
 * The id is named explicitly rather than inferred, so a publish that started while one contest was
 * running and landed after another had taken over is refused outright instead of being quietly entered
 * in the wrong place. One entry per person per contest, and a second one refuses the whole publish —
 * a listing the author only wanted in the contest must not appear outside it as a consolation.
 *
 * @param {string} eventId - The contest named in the body
 * @param {Object} user - The publishing user
 * @returns {Object|null} `{ status, body }` on refusal, otherwise null
 */
const contestEntryRefusal = (eventId, user) => {
  const active = Event.activeContest();
  if (!active || active.id !== eventId) {
    return refused('CONTEST_NOT_ACTIVE', 'That contest is not running. Refresh and try again.');
  }

  const existing = World.contestEntryFor(user.id, active.id);
  if (!existing) return null;

  return refused(
    'CONTEST_ALREADY_ENTERED',
    `You have already entered "${existing.name}" in ${active.title}. Withdraw it first to enter something else.`
  );
};

module.exports = { contestEntryRefusal };
