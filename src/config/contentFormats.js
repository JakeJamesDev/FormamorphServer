/**
 * What formats a client reads, per listing kind: from `X-Formamorph-Formats`, else the frozen table row of
 * its released version.
 */
const { compareVersions } = require('./clientVersion');
const { GATED_KINDS } = require('../utils/contentFormat');

/** The header, lowercase, as Node hands it over in `req.headers`. */
const FORMATS_HEADER = 'x-formamorph-formats';

/** The header as it is written, for the CORS allow-list. */
const FORMATS_HEADER_NAME = 'X-Formamorph-Formats';

/**
 * Per released version, v2.17.0 to v3.9.0, the highest format it reads per kind. Frozen: it never grows,
 * because every later client sends the header.
 */
const FROZEN_FORMATS = Object.freeze([
  ['2.17.0', 1, 1, 1],
  ['2.18.0', 1, 1, 1],
  ['2.19.0', 2, 1, 1],
  ['3.0.0', 3, 2, 2],
  ['3.0.1', 3, 2, 2],
  ['3.1.0', 4, 3, 3],
  ['3.1.1', 4, 3, 3],
  ['3.1.2', 4, 3, 3],
  ['3.2.0', 5, 3, 3],
  ['3.2.1', 5, 3, 3],
  ['3.2.2', 5, 3, 3],
  ['3.2.3', 6, 4, 3],
  ['3.3.0', 7, 5, 3],
  ['3.3.1', 8, 6, 3],
  ['3.3.2', 8, 6, 3],
  ['3.3.3', 8, 6, 3],
  ['3.4.0', 9, 7, 3],
  ['3.5.0', 10, 8, 3],
  ['3.5.1', 10, 8, 3],
  ['3.5.2', 10, 8, 3],
  ['3.6.0', 11, 9, 3],
  ['3.6.1', 11, 9, 3],
  ['3.6.2', 11, 9, 3],
  ['3.7.0', 12, 10, 3],
  ['3.8.0', 13, 11, 3],
  ['3.9.0', 14, 12, 3]
].map(([version, world, entity, dictionary]) => Object.freeze({
  version,
  formats: Object.freeze({ world, entity, dictionary, prompt: 1, mascot: 1 })
})));

/**
 * The frozen row for a released version: the newest row at or below it, else the oldest. An unreadable or
 * absent client header reads as 0.0.0, so it gets the oldest row.
 *
 * @param {string} version - The client's version
 * @returns {Object} Highest format per kind
 */
const frozenFormatsFor = (version) => {
  let row = FROZEN_FORMATS[0];
  for (const candidate of FROZEN_FORMATS) {
    if (compareVersions(version, candidate.version) >= 0) row = candidate;
  }
  return row.formats;
};

const HEADER_MAX = 512;
const ENTRY = /^([A-Za-z]{1,32})=(\d{1,6})$/;

/**
 * Read `X-Formamorph-Formats`: comma-separated `kind=format`. Unknown kinds drop; a malformed header reads
 * as absent, so the frozen table applies.
 *
 * @param {*} value - The raw header
 * @returns {Object|null} Highest format per known kind, or null
 */
const parseFormatsHeader = (value) => {
  if (typeof value !== 'string' || !value.trim() || value.length > HEADER_MAX) return null;

  const formats = {};
  for (const part of value.split(',')) {
    const match = ENTRY.exec(part.trim());
    if (!match) return null;
    const format = Number(match[2]);
    if (format < 1) return null;
    if (GATED_KINDS.includes(match[1])) formats[match[1]] = format;
  }
  return formats;
};

module.exports = { FORMATS_HEADER, FORMATS_HEADER_NAME, FROZEN_FORMATS, frozenFormatsFor, parseFormatsHeader };
