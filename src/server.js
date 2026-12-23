require('./config/loadEnv');

// Before anything opens a database or serves a request: a Signal's whole protection is that the address is
// salted before it is hashed, and an unsalted hash of an address is a lookup table away from the address.
// A deploy that forgets the salt must not write one row, so this is fatal rather than loud.
if (!process.env.SIGNAL_SALT) {
  console.error('SIGNAL_SALT is not set — refusing to start rather than write unsalted address hashes.');
  process.exit(1);
}

// Without the secret every token fails its check and answers 401, which signs out every client that asks.
if (!process.env.JWT_SECRET) {
  console.error('JWT_SECRET is not set — refusing to start rather than refuse every signed-in account.');
  process.exit(1);
}

const db = require('./config/db');
const { migrate } = require('./schema');
const { initStorage } = require('./utils/fileStorage');
const { sweepQuarantine, startQuarantineSweeper } = require('./utils/sweepQuarantine');
const { sweepSupporterExpiry, startSupporterExpirySweeper } = require('./utils/sweepSupporterExpiry');
const { sweepEvents, startEventSweeper } = require('./utils/sweepEvents');
const { sweepRetention, startRetentionSweeper } = require('./utils/sweepRetention');
const { sweepDeletions, startDeletionSweeper } = require('./utils/sweepDeletions');
const { startNetworkLists } = require('./utils/networkLists');
const { liftAllDue, startLiftSweeper } = require('./utils/accountStatus');
const { reconcilePatreon, startPatreonReconciler } = require('./utils/reconcilePatreon');
const { sweepHostedUsage, startHostedUsageSweeper } = require('./utils/sweepHostedUsage');
const { sweepDiscordBot, startDiscordBotSweeper } = require('./utils/sweepDiscordBot');
const { monitorProvider, startHostedMonitors } = require('./utils/hostedProvider');
const { rotateHiddenGems, startHiddenGemRotation } = require('./utils/rotateHiddenGems');
const { mailEnabled, missingMailKeys } = require('./utils/mail');
const { checkMailHealth, startMailHealthMonitor } = require('./utils/mailHealth');
const { checkStorage, startStorageMonitor } = require('./utils/storageCheck');
const { gracefulShutdown } = require('./utils/gracefulShutdown');
const { flushRefusedRequests, startRefusedRequestCounter } = require('./utils/refusedRequests');
const app = require('./app');

// Not fatal: the game works without mail. Verification and password reset do not.
if (!mailEnabled) {
  console.error(`Mail is off (${missingMailKeys.join(', ')} unset): no verification, reset or alert mail will be sent.`);
}

// Bring the schema up to date before serving, so a deploy that adds a table or a column needs nothing run
// by hand. Without this, forgetting `npm run init-db` leaves the new endpoints answering `no such table` —
// an outage caused by a step nobody sees until it is missed. `npm run init-db` still exists to run ahead
// of a deploy, and additionally seeds the admin account.
//
// Never fatal: a failed step must not take the process down, or a bad database turns into a boot loop
// under any restart policy. Booting with a loud error leaves the operator a running server to diagnose
// from, which is what this server did before any of this existed.
try {
  migrate(db);
} catch (error) {
  console.error('Schema setup failed — starting anyway; some endpoints may fail until resolved:', error);
}

// Initialize storage directories
initStorage();

// Clear anything whose quarantine ran out while the server was down, then keep checking on a timer. The
// catalog routes sweep too, so a missed tick can never serve a listing past its deadline.
void sweepQuarantine();
startQuarantineSweeper();

// Open any Supporter-only listing whose end date passed while the server was down, then keep checking.
// Reads check the date themselves, so a late tick is never visible to a player.
void sweepSupporterExpiry();
startSupporterExpirySweeper();

// The same arrangement for event windows: open or close anything whose moment passed while the server
// was down, then keep checking. The events routes sweep too, so a missed tick can never show a banner
// for something that is over.
void sweepEvents();
startEventSweeper();

// And for the addresses: let go of whatever passed its 90 days while the server was down, then keep
// letting go. Retention is a promise the privacy policy makes in writing, so nothing here waits for a
// reader.
sweepRetention();
startRetentionSweeper();

// Load the network lists the like routes classify against, then refresh them daily. A server with no
// lists yet stores no kind rather than failing a like.
startNetworkLists();

// And for the accounts that asked to go: erase whatever came due while the server was down, then keep
// erasing. A user was told a date, so the wait must not depend on the process having stayed up.
void sweepDeletions();
startDeletionSweeper();

// And for timed suspensions: lift whatever ended while the server was down, then keep lifting, so an account
// that never signs in is still returned to Normal and the lift is logged.
liftAllDue();
startLiftSweeper();

// And for Patreon tiers: correct every link from the member list now, then hourly, so a missed webhook
// is repaired within the hour.
void reconcilePatreon();
startPatreonReconciler();

// And for Formamorph AI usage: settle the calls a restart left open, then hourly, and drop rows past retention.
sweepHostedUsage();
startHostedUsageSweeper();

// And for the Discord help bot: drop rows past the setting's retention, now and hourly, even while the bot is off.
sweepDiscordBot();
startDiscordBotSweeper();

// And for the provider account: check its balance and store the days of spend it reports, now and hourly.
void monitorProvider();
startHostedMonitors();

// And for mail: read the SES account and the 7-day rates, now and hourly. Off with mail.
if (mailEnabled) {
  void checkMailHealth();
  startMailHealthMonitor();
}

// And for storage: measure the disks and the upload directories now, then hourly.
void checkStorage();
startStorageMonitor();

// And for Hidden Gems: rotate if one came due while the server was down, then check hourly.
rotateHiddenGems();
startHiddenGemRotation();

// And for refused requests: record the first counting day once, then write the counts every minute.
startRefusedRequestCounter();

// Set port
const PORT = process.env.PORT || 8797;

// Start server
const server = app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});

// The grace stays under systemd's 90 s stop timeout, so a stream still open is cut cleanly, not killed.
const shutdown = gracefulShutdown(server, {
  exit: (code) => {
    flushRefusedRequests();
    process.exit(code);
  }
});
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
