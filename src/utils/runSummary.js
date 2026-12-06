#!/usr/bin/env node

/**
 * Usage:
 *   npm run --silent summary -- --kind daily                       Print yesterday's health Summary as JSON
 *   npm run --silent summary -- --kind daily --until 2026-12-01    The same for an earlier day
 *   npm run --silent summary -- --kind weekly                      Print the last 7 full days against the 7 before
 *   npm run --silent summary -- --kind bugs                        Print the bug triage Summary
 *
 * Opens the database read-only. `--silent` keeps npm's own banner off standard output.
 */

// First: the config modules read the environment when they load.
require('../config/loadEnv');

const { SUMMARY_KINDS, PERIOD_KINDS } = require('../config/summary');
const { isPastDay } = require('./summaryPeriods');

const USAGE = `Usage: npm run --silent summary -- --kind <${SUMMARY_KINDS.join('|')}> [--until <day>]`;

const args = process.argv.slice(2);
const [kindFlag, kind, untilFlag, until] = args;
const hasValidUntil = args.length === 4 && untilFlag === '--until' && PERIOD_KINDS.includes(kind) && isPastDay(until, new Date());

if (kindFlag !== '--kind' || !SUMMARY_KINDS.includes(kind) || !(args.length === 2 || hasValidUntil)) {
  console.error(USAGE);
  process.exit(1);
}

process.env.DB_READONLY = '1';

try {
  const { buildSummary } = require('./summary');
  process.stdout.write(`${JSON.stringify(buildSummary(kind, { endDay: until }), null, 2)}\n`);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
