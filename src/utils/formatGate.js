/**
 * The one check every content door runs: refuse a listing whose format is above what the client reads.
 */
const { frozenFormatsFor } = require('../config/contentFormats');
const { formatRelease } = require('./contentFormat');
const { compareVersions } = require('../config/clientVersion');

/** One `feature` per refusal type, never per listing: the shipped dialog deduplicates on it. */
const FEATURES = Object.freeze({
  world: 'This world',
  entity: 'This entity',
  dictionary: 'This dictionary',
  prompt: 'This prompt preset',
  mascot: 'This mascot card'
});
const SOURCE_FEATURE = 'A required source';

/** Highest format per kind for this request: the header's, with the frozen row for any kind it omits. */
const readableFormats = (req) => ({ ...frozenFormatsFor(req.client.version), ...(req.formats || {}) });

/** Whether this request's client cannot read `listing`. Avatars and unfilled rows carry no format. */
const isNewer = (req, listing) => {
  if (!listing || listing.format === null || listing.format === undefined) return false;
  const readable = readableFormats(req)[listing.kind];
  return readable !== undefined && listing.format > readable;
};

/** The highest of the refused listings' first releases, or empty when any of them has none. */
const neededVersion = (listings) => {
  const versions = listings.map((listing) => formatRelease(listing.kind, listing.format));
  if (versions.some((version) => !version)) return '';
  return versions.reduce((high, version) => (compareVersions(version, high) > 0 ? version : high));
};

const refusalBody = (feature, minVersion) => ({
  success: false,
  code: 'CLIENT_UPDATE_REQUIRED',
  minVersion,
  feature,
  error: minVersion ? `${feature} needs Formamorph ${minVersion} or newer.` : `${feature} needs a newer Formamorph.`
});

/**
 * Answer 426 when the client cannot read `listing`, or any of `sources` (a world's required sources).
 *
 * @param {Object} req - Express request, carrying `client` and `formats`
 * @param {Object} res - Express response
 * @param {Object} listing - The row whose content is asked for, with `kind` and `format`
 * @param {Array<Object>} [sources] - Rows that must be readable too
 * @returns {boolean} Whether it answered
 */
const refuseNewer = (req, res, listing, sources = []) => {
  const refused = [listing, ...sources].filter((row) => isNewer(req, row));
  if (refused.length === 0) return false;

  const feature = refused[0] === listing ? FEATURES[listing.kind] : SOURCE_FEATURE;
  res.status(426).json(refusalBody(feature, neededVersion(refused)));
  return true;
};

module.exports = { refuseNewer };
