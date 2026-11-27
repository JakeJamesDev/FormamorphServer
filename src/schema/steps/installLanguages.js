const { addColumns } = require('../columns');

/**
 * The Device Language and AI Language of each Daily Send row. A row stored before the columns reads as
 * `unknown`, the same value a send with no readable body stores.
 */
const apply = (database) => addColumns(database, 'active_install_days', [
  ['device_language', "TEXT NOT NULL DEFAULT 'unknown'"],
  ['ai_language', "TEXT NOT NULL DEFAULT 'unknown'"]
]).length > 0;

module.exports = { name: 'installLanguages', apply };
