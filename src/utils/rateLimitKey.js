const crypto = require('crypto');
const { ipKeyGenerator } = require('express-rate-limit');
const { clientAddress } = require('./clientAddress');
const { addressGiven } = require('./emailAddress');
const { foldedUsername } = require('../config/username');

// Key the rate limiters on the real client rather than on the proxy that delivered it (see `clientAddress`).
// `ipKeyGenerator` normalizes IPv6 to a /56 block so one client can't cycle addresses within its prefix to
// dodge a limit; that normalization is a bucketing rule and belongs here rather than in the shared resolver.
const clientIpKeyGenerator = (req) => ipKeyGenerator(clientAddress(req));

// Bucket a reset request by the typed name, so every spelling that reaches one account shares one budget.
// The fold changes an address only by its case. Hashed, so the limiter's memory holds no readable addresses.
const resetAccountKeyGenerator = (req) => {
  const folded = foldedUsername(addressGiven(req.body && req.body.account) || '');

  return `reset:${crypto.createHash('sha256').update(folded).digest('hex')}`;
};

module.exports = { clientIpKeyGenerator, resetAccountKeyGenerator };
