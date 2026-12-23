const { parentPort, workerData } = require('worker_threads');
const db = require('../config/db');
const { buildUsageReport } = require('./hostedUsageReport');

// Builds one usage report on this thread's own read-only connection. One transaction, so a call that
// settles midway cannot give two figures different answers.
const report = db.transaction(() => buildUsageReport(workerData.days, new Date(workerData.now)))();
db.close();
parentPort.postMessage(report);
