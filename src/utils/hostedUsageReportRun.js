const path = require('path');
const { Worker } = require('worker_threads');
const { DB_PATH } = require('../config/paths');
const { buildUsageReport } = require('./hostedUsageReport');

/**
 * Runs the usage report in a worker thread. It reads a month of usage rows, which takes seconds, and on the
 * main thread every other request would wait for it.
 *
 * One report runs at a time, since each holds hundreds of megabytes. A second request for a range that is
 * already waiting or running shares its answer.
 */

const WORKER_PATH = path.join(__dirname, 'hostedUsageReportWorker.js');

/** Past this a report fails alone, before it can take the server's memory. */
const HEAP_LIMIT_MB = 1024;

/** Many times the longest report. Without a limit, one stuck worker would hold every later report. */
const TIME_LIMIT_MS = 60_000;

const inWorker = (days, now) => new Promise((resolve, reject) => {
  const worker = new Worker(WORKER_PATH, {
    workerData: { days, now: now.getTime() },
    env: { ...process.env, DB_READONLY: '1' },
    resourceLimits: { maxOldGenerationSizeMb: HEAP_LIMIT_MB }
  });
  let report;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    worker.terminate();
  }, TIME_LIMIT_MS);
  worker.once('message', (message) => { report = message; });
  worker.once('error', reject);
  // Settles on the exit, not the message, so the next report starts with this one's memory free.
  worker.once('exit', (code) => {
    clearTimeout(timer);
    if (report) resolve(report);
    else reject(new Error(timedOut ? `The usage report ran past ${TIME_LIMIT_MS / 1000} seconds` : `The usage report worker exited with code ${code}`));
  });
});

const pending = new Map();
let last = Promise.resolve();

/**
 * @param {number} days - Days in the range
 * @param {Date} [now] - The instant, for tests
 * @returns {Promise<Object>} What `buildUsageReport` returns
 */
const runUsageReport = (days, now = new Date()) => {
  // An in-memory database belongs to one connection, so a worker would read an empty one.
  if (DB_PATH === ':memory:') return Promise.resolve().then(() => buildUsageReport(days, now));

  if (!pending.has(days)) {
    const run = last.then(() => inWorker(days, now)).finally(() => pending.delete(days));
    last = run.catch(() => {});
    pending.set(days, run);
  }

  return pending.get(days);
};

module.exports = { runUsageReport };
