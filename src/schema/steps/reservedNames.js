const { RESERVED_USERNAMES } = require('../../config/username');
const { STAFF_ROLES } = require('../../config/roles');

/**
 * Flags each unflagged non-staff account whose folded name is reserved, so the app asks it to rename.
 *
 * No column or index marks it done, so it runs on every boot. It only sets the flag: a staff account keeps a
 * listed name, and an account demoted from staff is flagged on the next boot.
 */
const apply = (database) => {
  const { changes } = database.prepare(`
    UPDATE users SET username_rename_required = 1
    WHERE username_rename_required = 0
      AND username_key IN (SELECT value FROM json_each(@reserved))
      AND COALESCE(account_type, 'normal') NOT IN (SELECT value FROM json_each(@staff))
  `).run({ reserved: JSON.stringify(RESERVED_USERNAMES), staff: JSON.stringify(STAFF_ROLES) });

  if (!changes) return false;

  console.log(`Schema: reservedNames flagged ${changes} accounts for rename`);
  return true;
};

module.exports = { name: 'reservedNames', apply };
