const rateLimit = require('express-rate-limit');
const { clientIpKeyGenerator } = require('./rateLimitKey');
const { isStaff } = require('../config/roles');
const { codedError } = require('./codedError');

/**
 * A rate limit keyed on the account, for routes that need a sign-in. An address key would throttle a
 * household or a campus as one. The address is only the fallback for a request with no account, which
 * `protect` should already have refused; mount this after it.
 *
 * @param {number} windowMs - Window length
 * @param {number} limit - Requests per account per window
 * @param {string} error - The 429 message
 * @param {Object} [options]
 * @param {boolean} [options.skipStaff] - Staff are never counted or refused
 * @param {string} [options.code] - Makes the 429 a coded error with no params
 * @returns {Function} Express middleware
 */
const accountLimiter = (windowMs, limit, error, { skipStaff = false, code } = {}) => rateLimit({
  windowMs,
  limit,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => (req.user ? `user:${req.user.id}` : clientIpKeyGenerator(req)),
  skip: skipStaff ? (req) => isStaff(req.user) : undefined,
  message: code ? { success: false, ...codedError({ code, error }) } : { success: false, error }
});

module.exports = { accountLimiter };
