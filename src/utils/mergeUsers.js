// From a shell the database path comes from `.env`, and it must load before the db module opens a file.
if (require.main === module) require('../config/loadEnv');

const User = require('../models/User');
const AccountReferences = require('../models/AccountReferences');
const AuditLog = require('../models/AuditLog');
const { PLACEHOLDER_ID } = require('../config/accountDeletion');
const { deleteAvatar } = require('./fileStorage');
const { clearAccountCache } = require('./supporterProcessing');

/**
 * Fold one account into another: its listings, comments, likes, follows and history move to the kept
 * account, and the old account is erased.
 *
 * @param {string} fromName - The account that goes away
 * @param {string} intoName - The account that stays
 * @param {Object} [options]
 *   `dryRun` — report the merge and change nothing (default true)
 * @returns {Promise<Object>} `{ from, into, dryRun, moved, dropped, selfFollows, selfLikes, selfVotes, selfFlags, blockClosed, placements, notices }`
 * @throws {Error} When either account is missing, reserved, the same, or a rule refuses the merge
 */
const mergeUsers = async (fromName, intoName, { dryRun = true } = {}) => {
  const from = User.findByUsername(fromName);
  const into = User.findByUsername(intoName);
  if (!from) throw new Error(`User '${fromName}' not found`);
  if (!into) throw new Error(`User '${intoName}' not found`);
  if (from.id === into.id) throw new Error('Both names are the same account');
  if (from.id === PLACEHOLDER_ID || into.id === PLACEHOLDER_ID) {
    throw new Error('The reserved placeholder account cannot be merged');
  }

  // Every name below comes from the merge's own read: either account can be renamed after the lookup above.
  const { from: gone, into: kept, ...counts } = AccountReferences.merge(from.id, into.id, { dryRun });

  const summary = { from: gone.username, into: kept.username, dryRun, ...counts };
  if (dryRun) return summary;

  AuditLog.tryRecord({
    action: 'account_merged',
    actor: null,
    targetUser: { id: kept.id, username: kept.username },
    targetKind: 'account',
    targetName: kept.username,
    snippet: gone.username
  });

  // Past the commit. A failure leaves an orphan file, never a half-merged account.
  for (const [remove, arg] of [[deleteAvatar, gone.avatar_file], [clearAccountCache, gone.id]]) {
    if (!arg) continue;
    try {
      await remove(arg);
    } catch (error) {
      console.error(`Merged ${gone.username} but could not clean up ${arg}:`, error);
    }
  }

  return summary;
};

if (require.main === module) {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  const [fromName, intoName] = args.filter((arg) => !arg.startsWith('--'));

  if (!fromName || !intoName) {
    console.error('Usage: node mergeUsers.js <from> <into> [--apply]');
    process.exit(1);
  }

  mergeUsers(fromName, intoName, { dryRun: !apply })
    .then((summary) => console.log(JSON.stringify(summary, null, 2)))
    .catch((error) => {
      console.error(`Merge refused: ${error.message}`);
      process.exit(1);
    });
}

module.exports = { mergeUsers };
