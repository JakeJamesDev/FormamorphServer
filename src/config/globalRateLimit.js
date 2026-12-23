const { MINUTE_MS } = require('./time');

/** The loose limits every client address gets. Images have their own, since one page of listings loads dozens. */
const GLOBAL_WINDOW_MS = 15 * MINUTE_MS;
const GLOBAL_LIMIT = 1000;
const IMAGE_LIMIT = 2000;

/** The public image routes, which share the image limit. */
const IMAGE_PREFIXES = ['/api/thumbnails/', '/api/avatars/', '/api/event-posters/'];

/**
 * @param {string} path - A request path
 * @returns {boolean} Whether it counts against the image limit
 */
const isImagePath = (path) => IMAGE_PREFIXES.some((prefix) => path.startsWith(prefix));

module.exports = { GLOBAL_WINDOW_MS, GLOBAL_LIMIT, IMAGE_LIMIT, isImagePath };
