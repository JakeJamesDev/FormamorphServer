const { addColumns } = require('../columns');

/**
 * The catalog notice a server-written message renders from, per reader. A row without one is literal text:
 * every row from before the columns, every hand-written message, and every edited notice.
 */
const apply = (database) => addColumns(database, 'messages', [
  ['notice_kind', 'TEXT'],
  ['notice_params', 'TEXT']
]).length > 0;

module.exports = { name: 'messageNotices', apply };
