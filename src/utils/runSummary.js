#!/usr/bin/env node

/**
 * Usage:
 *   npm run --silent summary -- --kind bugs    Print the bug triage Summary as JSON
 *
 * Opens the database read-only. `--silent` keeps npm's own banner off standard output.
 */

const { SUMMARY_KINDS } = require('../config/summary');

const USAGE = `Usage: npm run --silent summary -- --kind <${SUMMARY_KINDS.join('|')}>`;

const args = process.argv.slice(2);
const kind = args.length === 2 && args[0] === '--kind' ? args[1] : null;

if (!SUMMARY_KINDS.includes(kind)) {
  console.error(USAGE);
  process.exit(1);
}

require('../config/loadEnv');
process.env.DB_READONLY = '1';

try {
  const { buildSummary } = require('./summary');
  process.stdout.write(`${JSON.stringify(buildSummary(kind), null, 2)}\n`);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
