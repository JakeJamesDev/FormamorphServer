const crypto = require('crypto');
const { ipKeyGenerator } = require('express-rate-limit');
const { clientAddress } = require('./clientAddress');
const { addressGiven } = require('./emailAddress');
const { foldedUsername } = require('../config/username');

// Key the rate limiters on the real client rather than on the proxy that delivered it (see `clientAddress`).
// `ipKeyGenerator` normalizes IPv6 to a /56 block so one client can't cycle addresses within its prefix to
// dodge a limit; that normalization is a bucketing rule and belongs here rather than in the shared resolver.
const clientIpKeyGenerator = (req) => ipKeyGenerator(clientAddress(req));

// Bucket by a typed name, so every spelling that reaches one account shares one budget. The fold changes
// an address only by its case. Hashed, so the limiter's memory holds no readable addresses.
const typedNameKey = (bucket, typed) => {
  const folded = foldedUsername(addressGiven(typed) || '');

  return `${bucket}:${crypto.createHash('sha256').update(folded).digest('hex')}`;
};

const resetAccountKeyGenerator = (req) => typedNameKey('reset', req.body && req.body.account);

const signInAddressKeyGenerator = (req) => typedNameKey('sign-in', req.body && req.body.username);

/** Whether a sign-in typed an email address and not a username. */
const signInTypedAddress = (req) => (addressGiven(req.body && req.body.username) || '').includes('@');

module.exports = { clientIpKeyGenerator, resetAccountKeyGenerator, signInAddressKeyGenerator, signInTypedAddress };
