/**
 * The database schema, and the one way to bring a database up to it.
 *
 * `migrate(db)` runs `STEPS` in order. Each step reads the live schema and changes only what is missing,
 * so a run is safe to repeat. A step may also seed a row the server ships with, on the same rule: it
 * writes only when the row is absent, so a later boot never overwrites an edited one. Tables come first
 * and indexes last, because an index may name a column a step adds. A step that rebuilds a table from a
 * fixed column list drops any column added before it, so a later column goes after the rebuild.
 *
 * Each step runs in its own transaction unless it says `atomic: false` and carries its own. A step that
 * throws stops the run, is rolled back, and is named in the error. The steps before it stay applied.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const STEPS = [
  require('./tables'),
  require('./steps/kind'),
  require('./steps/quarantine'),
  require('./steps/avatar'),
  require('./steps/authorRole'),
  require('./steps/reporterRole'),
  require('./steps/actorRole'),
  require('./steps/feedbackEdited'),
  require('./steps/feedbackQuestions'),
  require('./steps/acceptedAnswer'),
  require('./steps/feedbackCommentEdited'),
  require('./steps/commentEdited'),
  require('./steps/feedSeen'),
  require('./steps/tokenVersion'),
  require('./steps/contest'),
  require('./steps/poster'),
  require('./steps/eventPlacements'),
  require('./steps/posterPlacement'),
  require('./steps/reportParent'),
  require('./steps/ageGate'),
  require('./steps/privacyPolicy'),
  require('./steps/accountDeletion'),
  require('./steps/placeholderUser'),
  require('./steps/dropPreviewData'),
  require('./steps/emailVerification'),
  require('./steps/modelLicense'),
  require('./steps/linkedContent'),
  require('./steps/promptModels'),
  require('./steps/promptAppVersion'),
  require('./steps/placementTies'),
  require('./steps/likeClaims'),
  require('./steps/placeholderFlag'),
  require('./steps/changelogCount'),
  require('./steps/suspensionEnd'),
  require('./steps/moderationState'),
  require('./steps/auditTarget'),
  require('./steps/trustedAt'),
  require('./steps/feedbackNumber'),
  require('./steps/usernameRename'),
  require('./steps/usernameKey'),
  require('./steps/usernameTwins'),
  require('./steps/reservedNames'),
  require('./steps/pinnedAt'),
  require('./steps/supporterContent'),
  require('./steps/networkKind'),
  require('./steps/supporterTop'),
  require('./steps/hostedGrants'),
  require('./steps/warningAckWeek'),
  require('./steps/hostedUsageRetry'),
  require('./steps/hostedUsageDiagnostics'),
  require('./steps/hostedUsageTelemetry'),
  require('./steps/hiddenGems'),
  require('./steps/hostedRefusals'),
  require('./steps/activeInstalls'),
  require('./steps/activeInstallTotals'),
  require('./steps/mailLog'),
  require('./steps/emailMarker'),
  require('./steps/storageDays'),
  require('./steps/corefContributions'),
  require('./steps/corefEntityNames'),
  require('./steps/corefQuoteSpeakerData'),
  require('./steps/supporterSchedule'),
  require('./steps/markPicks'),
  require('./steps/installLanguages'),
  require('./steps/activeInstallLanguageTotals'),
  require('./steps/signalNetworkHash'),
  require('./steps/addressBlocks'),
  require('./steps/listingFormat'),
  require('./steps/tierHistory'),
  require('./steps/refusedRequests'),
  require('./steps/translationCorrections'),
  require('./steps/contributorAgreement'),
  require('./steps/translationReview'),
  require('./steps/translationModeration'),
  require('./steps/linkMemberStatus'),
  require('./steps/hostedRefusalPromptType'),
  require('./steps/accountLanguage'),
  require('./steps/messageNotices'),
  require('./steps/discordScreen'),
  require('./steps/discordTranscription'),
  require('./steps/discordImageReadOwed'),
  require('./steps/discordThreadId'),
  require('./steps/discordThreadCalls'),
  require('./steps/discordSolved'),
  require('./steps/discordJudged'),
  require('./steps/discordStaff'),
  require('./steps/discordErased'),
  require('./steps/discordScreenFailures'),
  require('./steps/reportTargetsGone'),
  require('./steps/placementAuthors'),
  require('./indexes')
];

/**
 * A 31-bit hash of every file in a schema folder, sorted by path, with line endings normalized.
 *
 * A new table changes `tables.js` without adding a step, so the version hashes the code, not the step count.
 *
 * @param {string} dir - The schema folder
 * @returns {number} Above zero, so it never reads as an unmigrated database
 */
const schemaVersionFor = (dir) => hashSchemaFiles(fs.readdirSync(dir, { recursive: true })
  .filter((file) => file.endsWith('.js'))
  .map((file) => ({ file: file.split(path.sep).join('/'), text: fs.readFileSync(path.join(dir, file), 'utf8') })));

/** The hash of `{ file, text }` entries, whatever order a file system lists them in. */
const hashSchemaFiles = (entries) => {
  const hash = crypto.createHash('sha256');
  for (const { file, text } of [...entries].sort((a, b) => (a.file < b.file ? -1 : 1))) {
    hash.update(`${file}\n`);
    hash.update(text.replace(/\r\n/g, '\n'));
  }

  return (hash.digest().readUInt32BE(0) & 0x7fffffff) || 1;
};

/** The version `migrate` stamps in `PRAGMA user_version` after a full run. The Discord bot waits for it. */
const SCHEMA_VERSION = schemaVersionFor(__dirname);

/**
 * The version a database was last fully migrated to, or 0 before any full run.
 *
 * @param {Object} database - An open connection
 * @returns {number}
 */
const schemaVersionOf = (database) => database.pragma('user_version', { simple: true });

/**
 * Bring a database up to the current schema.
 *
 * @param {Object} database - The connection to migrate
 * @returns {string[]} The names of the steps that changed something, in the order they ran
 * @throws {Error} The first step that fails, named, with the original error as its cause
 */
const migrate = (database) => {
  const applied = [];

  for (const step of STEPS) {
    const run = step.atomic === false ? step.apply : database.transaction(step.apply);
    let changed;

    try {
      changed = run(database);
    } catch (error) {
      throw new Error(`Schema step "${step.name}" failed: ${error.message}`, { cause: error });
    }

    if (changed) {
      applied.push(step.name);
      console.log(`Schema: applied ${step.name}`);
    }
  }

  // Only after every step, so a failed run leaves the version that tells the bot to keep waiting.
  database.pragma(`user_version = ${SCHEMA_VERSION}`);

  return applied;
};

module.exports = { migrate, SCHEMA_VERSION, schemaVersionOf, schemaVersionFor, hashSchemaFiles };
