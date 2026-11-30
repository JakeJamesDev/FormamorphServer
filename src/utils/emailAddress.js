/**
 * The two forms an email address is ever needed in: the one that gets written down, and the one that
 * decides whether two spellings are the same address.
 *
 * They are separate on purpose. What is stored keeps the capitals the person typed, because that is how
 * they read their own address back. What is compared throws them away, because the unique index does
 * too — so a comparison that kept them would disagree with the constraint it exists to anticipate.
 */

/**
 * The address a request is offering, or null when it is offering none.
 *
 * A form posts every box it has, so a field that is missing, empty, or nothing but spaces all mean the
 * same thing. Anything that is not a string is not an address either.
 *
 * @param {*} value - Whatever arrived in the email field
 * @returns {string|null} The address to store, or null when the field carries none
 */
const addressGiven = (value) => {
  if (typeof value !== 'string') return null;

  return value.trim() || null;
};

/**
 * The same address as everything that compares or buckets addresses sees it.
 *
 * ASCII folding only, matching the `NOCASE` collation on the unique index. Two addresses differing
 * solely in the case of a non-ASCII letter therefore read as two addresses in both places.
 *
 * @param {*} value - Whatever arrived in the email field, or an address off a row
 * @returns {string|null} The folded address, or null when there is none
 */
const foldedAddress = (value) => {
  const address = addressGiven(value);

  return address && address.toLowerCase();
};

/** Big providers whose near-misses are typos, never a real domain. */
const PROVIDERS = ['gmail.com', 'yahoo.com', 'hotmail.com', 'outlook.com', 'icloud.com'];

/** Real mail domains one edit away from a provider. */
const REAL_NEIGHBORS = new Set(['mail.com', 'email.com', 'ymail.com']);

const GMAIL_DOMAINS = new Set(['gmail.com', 'googlemail.com']);

/** Optimal string alignment distance, capped: anything past `cap` returns `cap + 1`. */
const editDistance = (a, b, cap) => {
  if (Math.abs(a.length - b.length) > cap) return cap + 1;
  const rows = [Array.from({ length: b.length + 1 }, (_, j) => j)];
  for (let i = 1; i <= a.length; i += 1) {
    rows[i] = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      rows[i][j] = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        rows[i][j] = Math.min(rows[i][j], rows[i - 2][j - 2] + 1);
      }
    }
  }
  return Math.min(rows[a.length][b.length], cap + 1);
};

/** Gmail's own username rule: 6 to 30 letters, digits or dots, with dots and any `+tag` not counted. */
const validGmailName = (local) => {
  const name = local.split('+')[0];
  if (!/^[a-z0-9.]+$/.test(name)) return false;
  const letters = name.replace(/\./g, '').length;
  return letters >= 6 && letters <= 30;
};

/**
 * Why mail to an address is sure to bounce, or null when nothing says it will.
 *
 * @param {string} address - An address `addressGiven` returned
 * @returns {{ suggestion?: string }|null} Null when deliverable as far as we can tell; `suggestion` is the
 *   address with a mistyped provider domain corrected
 */
const undeliverableReason = (address) => {
  const at = address.lastIndexOf('@');
  const local = address.slice(0, at).toLowerCase();
  const domain = address.slice(at + 1).toLowerCase();

  if (GMAIL_DOMAINS.has(domain)) return validGmailName(local) ? null : {};
  if (PROVIDERS.includes(domain) || REAL_NEIGHBORS.has(domain)) return null;

  const meant = PROVIDERS.find((provider) => editDistance(domain, provider, 1) <= 1);
  return meant ? { suggestion: `${address.slice(0, at)}@${meant}` } : null;
};

module.exports = { addressGiven, foldedAddress, undeliverableReason };
