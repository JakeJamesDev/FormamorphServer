const path = require('path');

/**
 * Every on-disk location the server reads or writes, in one place.
 *
 * One module rather than a copy per consumer: fileStorage, the thumbnails route, deleteUser, backupRestore,
 * and worldSnapshot all read from here, so the directories can't drift apart. Each is overridable by an
 * environment variable so user data can live outside the source tree (the defaults put uploads under
 * `src/`, which a redeploy or a clean checkout can wipe) and so tests can point at a scratch directory.
 *
 * Defaults reproduce the original hard-coded paths exactly, so an install that sets nothing is unchanged.
 */

const PROJECT_ROOT = path.join(__dirname, '..', '..');

/** Directory holding the SQLite database file. */
const DATA_DIR = process.env.DATA_DIR || path.join(PROJECT_ROOT, 'data');

/** The SQLite database itself. `:memory:` is honored as-is (tests), never joined to a directory. */
const DB_PATH = process.env.DB_PATH || path.join(DATA_DIR, 'exotic-dangerous.db');

/** The last good copy of each network list the classifier matches against. */
const NETWORK_LISTS_DIR = process.env.NETWORK_LISTS_DIR || path.join(DATA_DIR, 'network-lists');

/** The Discord bot's own files: the last good help pack. */
const DISCORD_BOT_DIR = process.env.DISCORD_BOT_DIR || path.join(DATA_DIR, 'discord-bot');

/** Root for user uploads; the worlds/thumbnails directories hang off it. */
const STORAGE_ROOT = process.env.STORAGE_ROOT || path.join(PROJECT_ROOT, 'src', 'storage');

const WORLDS_DIR = path.join(STORAGE_ROOT, 'worlds');
const THUMBNAILS_DIR = path.join(STORAGE_ROOT, 'thumbnails');

/** Pending updates' content and thumbnails, apart so a review decision never deletes a live file. */
const PENDING_DIR = path.join(STORAGE_ROOT, 'pending');

/** Profile images. Separate from thumbnails so a listing's art and a person's face never collide. */
const AVATARS_DIR = path.join(STORAGE_ROOT, 'avatars');

/** Event poster artwork. Its own directory so deleting an event can never reach a listing's thumbnail. */
const EVENT_POSTERS_DIR = path.join(STORAGE_ROOT, 'event-posters');

/** Supporter-only content. No route serves this directory; only the storage interface reaches it. */
const SUPPORTER_PRIVATE_DIR = path.join(STORAGE_ROOT, 'supporter-private');

/** Local database snapshots and `npm run backup` copies. Overridable so tests can use a scratch directory. */
const BACKUPS_DIR = process.env.BACKUPS_DIR || path.join(PROJECT_ROOT, 'backups');

/** Daily files of routine request lines. Not in the journal, so they are kept by age and not by size. */
const REQUEST_LOGS_DIR = process.env.REQUEST_LOGS_DIR || path.join(PROJECT_ROOT, 'logs');

/** The bundled fingerprint list, copied in from the client repo. Tests point it at a fixture list. */
const BUNDLED_FINGERPRINTS_PATH = process.env.BUNDLED_FINGERPRINTS_PATH
  ? path.resolve(PROJECT_ROOT, process.env.BUNDLED_FINGERPRINTS_PATH)
  : path.join(PROJECT_ROOT, 'src', 'config', 'bundledFingerprints.json');

module.exports = {
  PROJECT_ROOT,
  DATA_DIR,
  DB_PATH,
  NETWORK_LISTS_DIR,
  DISCORD_BOT_DIR,
  STORAGE_ROOT,
  WORLDS_DIR,
  THUMBNAILS_DIR,
  PENDING_DIR,
  AVATARS_DIR,
  EVENT_POSTERS_DIR,
  SUPPORTER_PRIVATE_DIR,
  BACKUPS_DIR,
  REQUEST_LOGS_DIR,
  BUNDLED_FINGERPRINTS_PATH,
};
