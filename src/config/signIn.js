/**
 * How many wrong sign-ins one typed email address may cause, and over what window.
 *
 * The per-IP budget does nothing against a list of leaked addresses and passwords tried from many
 * addresses, so this one counts the address typed. Only refused sign-ins count. A typed username has
 * no such budget: usernames are public, so a budget on one would let anybody keep its owner out.
 */

const { MINUTE_MS } = require('./time');

const SIGN_IN_ADDRESS_LIMIT = 10;
const SIGN_IN_ADDRESS_WINDOW_MS = 15 * MINUTE_MS;

module.exports = { SIGN_IN_ADDRESS_LIMIT, SIGN_IN_ADDRESS_WINDOW_MS };
