const { validateClientMinimums } = require('./clientVersion');
const { ANONYMOUS_LIKES, validateAnonymousLikes } = require('./anonymousLikes');
const { LISTING_REVIEW, validateListingReview } = require('./listingReview');
const { USERNAME_RENAME_GATE, validateUsernameRenameGate } = require('./username');
const { NETWORK_KIND, validateNetworkKind } = require('./networkKind');
const { ACTIVE_INSTALLS, validateActiveInstalls } = require('./activeInstalls');
const { HOSTED_AI, HOSTED_AI_DEFAULT, HOSTED_BALANCE_ALERTED, validateHostedAi } = require('./hostedAi');
const { MAIL_SES_ACCOUNT, MAIL_ALERTS } = require('./mail');
const { STORAGE_ALERTS } = require('./storage');
const { TIER_HISTORY, TIER_HISTORY_SINCE, validateTierHistory } = require('./tierHistory');
const { REFUSED_REQUESTS_SINCE } = require('./refusedRequests');
const { REFUSAL_ALERT_LEVEL, validateRefusalAlertLevel } = require('./refusalAlert');
const { DISCORD_BOT, DISCORD_BOT_DEFAULT, validateDiscordBot } = require('./discordBot');
const {
  MIN_FLAGGED, FLAGGED_SHARE, BURST_SIZE, BURST_WINDOW_MINUTES,
  validateMinFlagged, validateFlaggedShare, validateBurstSize, validateBurstWindow
} = require('./likesMarker');

/**
 * The settings staff can change without a deploy.
 *
 * One row per setting in the `settings` table, holding JSON. Every key is declared here with the value it
 * has before anyone writes one and the check its writes must pass, so an unknown key is refused at the
 * route rather than stored, and a stored value is always one the reader can act on. What a particular
 * setting means belongs to the module that reads it, not here.
 */

/** What a client must be running to reach a route: `{ "POST /api/reports": { minVersion, feature } }`. */
const CLIENT_MINIMUMS = 'client_minimums';

/**
 * Where these routes are mounted, shared with `app.js` so the mount and the exemption cannot drift.
 *
 * The minimum gate never applies here, whatever the map says. A minimum over this path would refuse the
 * one request that can lower it, leaving a mistake that no client could undo and only a hand-edited
 * database could clear.
 */
const SETTINGS_PATH = '/api/settings';

/** The Patreon creator token pair: `{ accessToken, refreshToken, expiresAt }`. Null until the first refresh. */
const PATREON_CREATOR_TOKENS = 'patreon_creator_tokens';

/** The Patreon title of each tier, by tier key: `{ supporter, supporter_plus, supporter_top }`, each a string or null. */
const PATREON_TIER_NAMES = 'patreon_tier_names';

/** Internal: how many hourly Patreon reconciles in a row have failed. */
const PATREON_RECONCILE_FAILURES = 'patreon_reconcile_failures';

/** Internal: the UTC day of the last successful Patreon history read, 'YYYY-MM-DD', or null. */
const PATREON_HISTORY_READ_DAY = 'patreon_history_read_day';

const PATREON_TIER_PRICES = 'patreon_tier_prices';

/** Internal: the one Hidden Gems download backfill's run, `{ ranAt, backups, downloads }`. Null until it runs. */
const HIDDEN_GEM_BACKFILL = 'hidden_gem_backfill';

/** Every setting there is, by key. */
const SETTINGS = {
  [CLIENT_MINIMUMS]: { default: {}, validate: validateClientMinimums },
  // Off until the privacy text that states the collection is live, then the operator's to turn on — and
  // the emergency stop if a flood ever needs one. `config/anonymousLikes` says what it gates.
  [ANONYMOUS_LIKES]: { default: false, validate: validateAnonymousLikes },
  // Off until the client that shows a pending listing ships. Admin-only, so one mod cannot turn it off.
  [LISTING_REVIEW]: { default: false, validate: validateListingReview, adminOnly: true },
  // Off until the client that answers the rename refusal ships. `config/username` says what it gates.
  [USERNAME_RENAME_GATE]: { default: false, validate: validateUsernameRenameGate, adminOnly: true },
  // Off until the privacy text that states the collection is live. `config/networkKind` says what it gates.
  [NETWORK_KIND]: { default: false, validate: validateNetworkKind },
  // Off until the privacy text that states the Daily Send is live. `config/activeInstalls` says what it gates.
  [ACTIVE_INSTALLS]: { default: false, validate: validateActiveInstalls },
  // Off until the privacy text that states the recording is live. `stamps` keeps the time it went on.
  [TIER_HISTORY]: { default: false, validate: validateTierHistory, stamps: TIER_HISTORY_SINCE },
  // The Likes Marker thresholds, read on every audit read. `config/likesMarker` says what each means.
  [MIN_FLAGGED]: { default: 5, validate: validateMinFlagged },
  [FLAGGED_SHARE]: { default: 0.5, validate: validateFlaggedShare },
  [BURST_SIZE]: { default: 8, validate: validateBurstSize },
  [BURST_WINDOW_MINUTES]: { default: 15, validate: validateBurstWindow },
  // Models, prices and proxy limits. `adminRead` hides it from moderators too: it holds cost data.
  [HOSTED_AI]: { default: HOSTED_AI_DEFAULT, validate: validateHostedAi, adminOnly: true, adminRead: true },
  // Null is off. Admin-only, so one mod cannot silence it. `config/refusalAlert` says what it means.
  [REFUSAL_ALERT_LEVEL]: { default: null, validate: validateRefusalAlertLevel, adminOnly: true },
  // The Discord bot's switches, models, prices and limits. `adminRead`: it holds cost data and a GitHub token.
  [DISCORD_BOT]: { default: DISCORD_BOT_DEFAULT, validate: validateDiscordBot, adminOnly: true, adminRead: true },
  // Written only by `utils/patreon`. Internal, so the staff routes never show or take a token.
  [PATREON_CREATOR_TOKENS]: { default: null, internal: true },
  // Written only by `utils/tierNames`. Internal: the prices come from Patreon, in cents.
  [PATREON_TIER_PRICES]: {
    default: { supporter: null, supporter_plus: null, supporter_top: null },
    internal: true
  },
  // Written only by `utils/tierNames`. Internal: the names come from Patreon, never from staff.
  [PATREON_TIER_NAMES]: {
    default: { supporter: null, supporter_plus: null, supporter_top: null },
    internal: true
  },
  // Written only by `utils/hostedProvider`: whether the low-balance alert went out since the last good reading.
  [HOSTED_BALANCE_ALERTED]: { default: false, internal: true },
  // Written only by `utils/reconcilePatreon`: the run of failed hourly reconciles, so a restart keeps the count.
  [PATREON_RECONCILE_FAILURES]: { default: 0, internal: true },
  // Written only by `utils/reconcilePatreon`, so the history read runs once per UTC day across restarts.
  [PATREON_HISTORY_READ_DAY]: { default: null, internal: true },
  // Written only by `utils/backfillDownloadDays`, so a second run is refused.
  [HIDDEN_GEM_BACKFILL]: { default: null, internal: true },
  // Written only by `utils/mailHealth`: the last good SES account read, kept through a failed one.
  [MAIL_SES_ACCOUNT]: { default: null, internal: true },
  // Written only by `utils/mailHealth`, so a restart neither repeats an alert nor forgets one.
  [MAIL_ALERTS]: { default: { status: null, bounce: false, complaint: false }, internal: true },
  // Written only by `utils/storageAlerts`, so a restart neither repeats a disk alert nor forgets one.
  [STORAGE_ALERTS]: { default: {}, internal: true },
  // Written only by `Setting.set` when `tier_history` turns on or off.
  [TIER_HISTORY_SINCE]: { default: null, internal: true },
  // Written only by `utils/refusedRequests`, once, at the first boot that counts.
  [REFUSED_REQUESTS_SINCE]: { default: null, internal: true }
};

/**
 * Whether this server has a setting by that name.
 *
 * @param {*} key - A key from a route parameter
 * @returns {boolean} Whether it is one of ours
 */
const isSetting = (key) => typeof key === 'string' && Object.prototype.hasOwnProperty.call(SETTINGS, key);

/**
 * Whether staff can read and write a setting through the settings routes.
 *
 * @param {*} key - A key from a route parameter
 * @returns {boolean} Whether it is one of ours and not internal
 */
const isStaffSetting = (key) => isSetting(key) && !SETTINGS[key].internal;

/**
 * The value a setting has before anyone writes one. A fresh copy, so a caller cannot edit the default.
 *
 * @param {string} key - A declared setting
 * @returns {*} Its default
 */
const defaultFor = (key) => JSON.parse(JSON.stringify(SETTINGS[key].default));

module.exports = {
  CLIENT_MINIMUMS,
  HIDDEN_GEM_BACKFILL,
  PATREON_CREATOR_TOKENS,
  PATREON_RECONCILE_FAILURES,
  PATREON_HISTORY_READ_DAY,
  PATREON_TIER_NAMES,
  PATREON_TIER_PRICES,
  SETTINGS_PATH,
  SETTINGS,
  isSetting,
  isStaffSetting,
  defaultFor
};
