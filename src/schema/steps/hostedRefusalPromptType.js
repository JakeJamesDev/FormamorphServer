const { columnNames } = require('../columns');

/**
 * `hosted_refusals.prompt_type`: the prompt type of a window refusal, and '' for none or any other code.
 *
 * The unique key gains the column, so each type keeps its own total. '' rather than NULL, because SQLite
 * treats NULLs as distinct in a unique index and the upsert would stop merging.
 */
const apply = (database) => {
  if (columnNames(database, 'hosted_refusals').includes('prompt_type')) return false;

  database.exec(`
    ALTER TABLE hosted_refusals ADD COLUMN prompt_type TEXT NOT NULL DEFAULT '';
    DROP INDEX idx_hosted_refusals_key;
    CREATE UNIQUE INDEX idx_hosted_refusals_key ON hosted_refusals(day, user_id, code, tier, prompt_type);
  `);

  return true;
};

module.exports = { name: 'hostedRefusalPromptType', apply };
