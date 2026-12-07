const { addColumns } = require('../columns');

/** The Account Language: the UI Language the client last reported. Null until a report, so there is no backfill. */
const apply = (database) => addColumns(database, 'users', [
  ['language', 'TEXT']
]).length > 0;

module.exports = { name: 'accountLanguage', apply };
