const { addColumns } = require('../columns');

/**
 * `patreon_links.member_status` and `patreon_links.paid_through`: the member's Member status and, for a
 * `pending_cancel` member, the UTC day its paid access ends. Null with no good read.
 */
const apply = (database) => addColumns(database, 'patreon_links', [
  ['member_status', 'TEXT'],
  ['paid_through', 'TEXT']
]).length > 0;

module.exports = { name: 'linkMemberStatus', apply };
