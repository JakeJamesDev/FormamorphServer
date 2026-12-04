const rateLimit = require('express-rate-limit');
const { clientIpKeyGenerator } = require('./rateLimitKey');

/**
 * A rate limit keyed on the account, for routes that need a sign-in. An address key would throttle a
 * household or a campus as one. The address is only the fallback for a request with no account, which
 * `protect` should already have refused; mount this after it.
 *
 * @param {number} windowMs - Window length
 * @param {number} limit - Requests per account per window
 * @param {string} error - The 429 message
 * @returns {Function} Express middleware
 */
const accountLimiter = (windowMs, limit, error) => rateLimit({
  windowMs,
  limit,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => (req.user ? `user:${req.user.id}` : clientIpKeyGenerator(req)),
  message: { success: false, error }
});

module.exports = { accountLimiter };
