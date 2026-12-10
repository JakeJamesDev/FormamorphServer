const { SCHEMA_VERSION, schemaVersionOf } = require('../schema');

const sleepFor = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/**
 * Wait until the API, running this same schema code, has migrated the shared database.
 *
 * The bot never migrates: two processes running steps on one file would race.
 *
 * @param {Object} database - An open connection
 * @param {Object} [options]
 * @param {Function} [options.sleep] - Waits the given milliseconds
 * @param {Function} [options.log] - Receives one line on the first wait
 * @returns {Promise<number>} The version found
 */
const waitForSchema = async (database, { sleep = sleepFor, log = console.log } = {}) => {
  const expected = SCHEMA_VERSION;
  const intervalMs = 5000;
  let version = schemaVersionOf(database);
  if (version !== expected) log(`Waiting for the API to migrate the database: schema ${version}, need ${expected}.`);
  while (version !== expected) {
    await sleep(intervalMs);
    version = schemaVersionOf(database);
  }

  return version;
};

module.exports = { waitForSchema };
