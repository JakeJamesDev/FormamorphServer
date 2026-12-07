const {
  PATREON_CLIENT_ID, PATREON_CLIENT_SECRET, PATREON_REDIRECT_URI, PATREON_CREATOR_ACCESS_TOKEN,
  PATREON_CREATOR_REFRESH_TOKEN, PATREON_CAMPAIGN_ID
} = require('../config/patreon');
const { PATREON_CREATOR_TOKENS } = require('../config/settings');
const { DAY_MS } = require('../config/time');
const Setting = require('../models/Setting');
const { parsedMember } = require('./memberStatus');

/**
 * The one module that calls Patreon, and the seam a test replaces.
 *
 * A client is `{ identify(code), members(accessToken), refresh(refreshToken) }`. `identify` exchanges the
 * OAuth code and returns only the Patreon user ID, so a member's tokens never leave this file. `members`
 * reads the whole campaign member list as `memberFrom` shapes it; the Member status is derived above the seam.
 * `refresh` trades the creator refresh token for a new pair. The creator token pair is kept above the seam, so
 * a fake client runs the same refresh rules. `tierTitles` reads each tier's display title and answers
 * `{ via, titles }`, `titles` being Patreon tier ID to title.
 * `pledgeHistory(accessToken)` reads every member's pledge events as `pledgeEventsFrom` shapes them, with no
 * member or user.
 */

/** Thrown when Patreon answers 401: the token is expired or revoked. */
class PatreonAuthError extends Error {}

const AUTHORIZE_URL = 'https://www.patreon.com/oauth2/authorize';
const TOKEN_URL = 'https://www.patreon.com/api/oauth2/token';
const API_BASE = 'https://www.patreon.com/api/oauth2/v2';

/** Patreon may drop a request without one. */
const USER_AGENT = 'Formamorph - Account Server';

/** The largest page the member list serves. */
const MEMBER_PAGE_SIZE = 1000;

/** The member fields each read requests. */
const MEMBER_FIELDS = 'pledge_relationship_start,patron_status,next_charge_date,will_pay_amount_cents,is_gifted';

/** What the hourly member read asks for. */
const MEMBER_QUERY = { include: 'currently_entitled_tiers,user', 'fields[member]': MEMBER_FIELDS };

/** What the daily history read asks for: the pledge events only, with no member field and no user. */
const HISTORY_QUERY = { include: 'pledge_history', 'fields[pledge-event]': 'date,type,payment_status' };

const REQUEST_TIMEOUT_MS = 15000;

/** How long before its expiry the creator token is refreshed. The hourly reconcile reads well inside it. */
const TOKEN_REFRESH_MARGIN_MS = DAY_MS;

/**
 * Patreon's approval page for a member, with only the `identity` scope.
 *
 * @param {string} state - The signed state the callback verifies
 * @returns {string} The URL to send the member to
 */
const authorizeUrl = (state) => `${AUTHORIZE_URL}?${new URLSearchParams({
  response_type: 'code',
  client_id: PATREON_CLIENT_ID,
  redirect_uri: PATREON_REDIRECT_URI,
  scope: 'identity',
  state
})}`;

/**
 * One request to Patreon, answered as JSON.
 *
 * @param {string} url - The full URL
 * @param {Object} [init] - fetch options; the User-Agent is added here
 * @returns {Promise<Object>} The parsed body
 * @throws {PatreonAuthError} A 401 answer
 * @throws {Error} Any other non-2xx answer, with Patreon's status
 */
const request = async (url, init = {}) => {
  const response = await fetch(url, {
    ...init,
    headers: { ...init.headers, 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  });

  if (!response.ok) {
    const message = `Patreon refused ${new URL(url).pathname} (${response.status})`;
    throw response.status === 401 ? new PatreonAuthError(message) : new Error(message);
  }

  return response.json();
};

/**
 * One member resource, from a member-list page or a webhook body, in our shape.
 *
 * @param {Object} member - A JSON:API member resource
 * @returns {{ patreonUserId: string, tierIds: string[], pledgeStart: string|null, patronStatus: string|null,
 *   nextPaymentCents: number|null, gifted: boolean, nextChargeDate: string|null }|null} Null without a user
 */
const memberFrom = (member) => {
  const patreonUserId = member.relationships?.user?.data?.id;
  if (!patreonUserId) return null;
  const attributes = member.attributes || {};

  return {
    patreonUserId: String(patreonUserId),
    tierIds: (member.relationships?.currently_entitled_tiers?.data || []).map((tier) => String(tier.id)),
    pledgeStart: attributes.pledge_relationship_start || null,
    patronStatus: attributes.patron_status || null,
    nextPaymentCents: Number.isInteger(attributes.will_pay_amount_cents) ? attributes.will_pay_amount_cents : null,
    gifted: attributes.is_gifted === true,
    nextChargeDate: attributes.next_charge_date || null
  };
};

/**
 * Tier ID to title from the tier resources of a reply's `included` list. A resource with no title is left out.
 *
 * @param {Object} page - A JSON:API reply
 * @returns {Object<string, string>} Titles by Patreon tier ID
 */
const tierTitlesFrom = (page) => Object.fromEntries(
  (page?.included || [])
    .filter((resource) => resource?.type === 'tier' && typeof resource.attributes?.title === 'string')
    .map((resource) => [String(resource.id), resource.attributes.title])
);

/**
 * Tier ID to price in cents from the tier resources of a reply's `included` list. A resource with no whole price is left out.
 *
 * @param {Object} page - A JSON:API reply
 * @returns {Object<string, number>} Prices in cents by Patreon tier ID
 */
const tierPricesFrom = (page) => Object.fromEntries(
  (page?.included || [])
    .filter((resource) => resource?.type === 'tier' && Number.isInteger(resource.attributes?.amount_cents))
    .map((resource) => [String(resource.id), resource.attributes.amount_cents])
);

/**
 * The pledge events of a reply's `included` list, by resource ID so a repeat is kept once.
 *
 * @param {Object} page - A JSON:API reply
 * @returns {Map<string, { date: string, type: string|null, paymentStatus: string|null }>} Events with a date
 */
const pledgeEventsFrom = (page) => new Map(
  (page?.included || [])
    .filter((resource) => resource?.type === 'pledge-event' && typeof resource.attributes?.date === 'string')
    .map((resource) => [String(resource.id), {
      date: resource.attributes.date,
      type: resource.attributes.type || null,
      paymentStatus: resource.attributes.payment_status || null
    }])
);

/**
 * Read the whole member list one page at a time.
 *
 * @param {string} accessToken - The creator token
 * @param {Object} memberQuery - The query values for the call
 * @param {(page: Object) => void} onPage - Called with each reply
 */
const eachMemberPage = async (accessToken, memberQuery, onPage) => {
  let cursor = null;

  do {
    const query = new URLSearchParams({ 'page[count]': String(MEMBER_PAGE_SIZE), ...memberQuery });
    if (cursor) query.set('page[cursor]', cursor);

    const page = await request(`${API_BASE}/campaigns/${PATREON_CAMPAIGN_ID}/members?${query}`, {
      headers: { Authorization: `Bearer ${accessToken}` }
    });

    onPage(page);
    cursor = page.meta?.pagination?.cursors?.next || null;
  } while (cursor);
};

/** The client that talks to Patreon. */
const httpClient = {
  identify: async (code) => {
    const tokens = await request(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        grant_type: 'authorization_code',
        client_id: PATREON_CLIENT_ID,
        client_secret: PATREON_CLIENT_SECRET,
        redirect_uri: PATREON_REDIRECT_URI
      }).toString()
    });

    if (!tokens?.access_token) throw new Error('Patreon sent no access token');

    const identity = await request(`${API_BASE}/identity`, {
      headers: { Authorization: `Bearer ${tokens.access_token}` }
    });

    const id = identity?.data?.id;
    if (!id) throw new Error('Patreon sent an identity with no user ID');

    return String(id);
  },

  members: async (accessToken) => {
    const members = [];

    await eachMemberPage(accessToken, MEMBER_QUERY, (page) => {
      for (const member of page.data || []) {
        const parsed = memberFrom(member);
        if (parsed) members.push(parsed);
      }
    });

    return members;
  },

  // The campaign call names every tier, members or not. Its `include=tiers` is undocumented, so a refusal
  // or a reply with no title falls back to the tiers the members call includes.
  tierTitles: async (accessToken) => {
    try {
      const query = new URLSearchParams({ include: 'tiers', 'fields[tier]': 'title,amount_cents' });
      const campaign = await request(`${API_BASE}/campaigns/${PATREON_CAMPAIGN_ID}?${query}`, {
        headers: { Authorization: `Bearer ${accessToken}` }
      });

      const titles = tierTitlesFrom(campaign);
      if (Object.keys(titles).length) return { via: 'campaign', titles, prices: tierPricesFrom(campaign) };
    } catch (error) {
      if (error instanceof PatreonAuthError) throw error;
    }

    const titles = {};
    const prices = {};
    await eachMemberPage(accessToken, { include: 'currently_entitled_tiers', 'fields[tier]': 'title,amount_cents' }, (page) => {
      Object.assign(titles, tierTitlesFrom(page));
      Object.assign(prices, tierPricesFrom(page));
    });

    return { via: 'members', titles, prices };
  },

  pledgeHistory: async (accessToken) => {
    const events = new Map();

    await eachMemberPage(accessToken, HISTORY_QUERY, (page) => {
      for (const [id, event] of pledgeEventsFrom(page)) events.set(id, event);
    });

    return [...events.values()];
  },

  refresh: async (refreshToken) => {
    const tokens = await request(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
        client_id: PATREON_CLIENT_ID,
        client_secret: PATREON_CLIENT_SECRET
      }).toString()
    });

    if (!tokens?.access_token) throw new Error('Patreon sent no access token');

    return { accessToken: tokens.access_token, refreshToken: tokens.refresh_token, expiresIn: tokens.expires_in };
  }
};

let client = httpClient;

/** Put a client in place of the real one. Tests only. */
const setPatreonClient = (replacement) => { client = replacement; };

/** Put the real client back. */
const resetPatreonClient = () => { client = httpClient; };

/**
 * Exchange an OAuth code for the Patreon user ID behind it. The member's tokens are dropped here.
 *
 * @param {string} code - The single-use code from the callback
 * @returns {Promise<string>} The Patreon user ID
 */
const identifyMember = (code) => client.identify(code);

/**
 * The creator token pair: the stored one, or the environment pair before the first refresh.
 *
 * @returns {{ accessToken: string, refreshToken: string, expiresAt: string|null, fromEnvironment?: boolean }}
 *   The pair to read with
 */
const creatorTokens = () => Setting.get(PATREON_CREATOR_TOKENS) || {
  accessToken: PATREON_CREATOR_ACCESS_TOKEN,
  refreshToken: PATREON_CREATOR_REFRESH_TOKEN,
  expiresAt: null,
  fromEnvironment: true
};

// One refresh at a time: Patreon may retire a refresh token once it is used.
let refreshing = null;

/**
 * Trade the refresh token for a new pair and store it, so the pair survives a restart.
 *
 * @param {{ refreshToken: string }} tokens - The pair being replaced
 * @returns {Promise<{ accessToken: string, refreshToken: string, expiresAt: string|null }>} The new pair
 */
const refreshCreatorTokens = (tokens) => {
  refreshing ||= (async () => {
    try {
      const fresh = await client.refresh(tokens.refreshToken);
      return Setting.set(PATREON_CREATOR_TOKENS, {
        accessToken: fresh.accessToken,
        refreshToken: fresh.refreshToken || tokens.refreshToken,
        expiresAt: Number.isFinite(fresh.expiresIn) ? new Date(Date.now() + fresh.expiresIn * 1000).toISOString() : null
      });
    } finally {
      refreshing = null;
    }
  })();

  return refreshing;
};

// The environment pair refreshes once to store the pair and learn its expiry. A stored pair without an
// expiry refreshes only on a refusal.
const needsRefresh = ({ expiresAt, fromEnvironment }) => Boolean(fromEnvironment)
  || (Boolean(expiresAt) && Date.parse(expiresAt) - Date.now() < TOKEN_REFRESH_MARGIN_MS);

/**
 * The pair to read with, refreshed ahead of its expiry. A failed early refresh keeps the current pair,
 * which still works until Patreon refuses it.
 *
 * @returns {Promise<{ accessToken: string, refreshToken: string, expiresAt: string|null }>} The pair
 */
const readyCreatorTokens = async () => {
  const tokens = creatorTokens();
  if (!needsRefresh(tokens)) return tokens;

  try {
    return await refreshCreatorTokens(tokens);
  } catch (error) {
    console.error('Patreon creator token refresh failed:', error);
    return tokens;
  }
};

/**
 * Run a creator read. The token is refreshed ahead of its expiry, and once on a refusal before the read is
 * retried.
 *
 * @param {(accessToken: string) => Promise<*>} read - The client call
 * @returns {Promise<*>} What the call answered
 */
const withCreatorToken = async (read) => {
  let tokens = await readyCreatorTokens();

  try {
    return await read(tokens.accessToken);
  } catch (error) {
    if (!(error instanceof PatreonAuthError)) throw error;
    // A read that failed alongside a finished refresh retries with the new pair instead of refreshing again.
    const current = creatorTokens();
    tokens = current.accessToken !== tokens.accessToken ? current : await refreshCreatorTokens(current);
    return read(tokens.accessToken);
  }
};

/**
 * Every member of the campaign, read with the creator token, each with its Member status.
 *
 * @returns {Promise<Array<{ patreonUserId: string, tierIds: string[], pledgeStart: string|null, status: string,
 *   paidThrough: string|null }>>} Members
 */
const listMembers = async () => (await withCreatorToken((accessToken) => client.members(accessToken))).map(parsedMember);

/**
 * Every pledge event of every campaign member, read with the creator token. No member or user comes with them.
 *
 * @returns {Promise<Array<{ date: string, type: string|null, paymentStatus: string|null }>>} Events
 */
const listPledgeEvents = () => withCreatorToken((accessToken) => client.pledgeHistory(accessToken));

/**
 * The Patreon title of each tier, read with the creator token.
 *
 * @returns {Promise<{ via: 'campaign'|'members', titles: Object<string, string> }>} Titles by tier ID
 */
const listTierTitles = () => withCreatorToken((accessToken) => client.tierTitles(accessToken));

module.exports = {
  PatreonAuthError,
  authorizeUrl,
  identifyMember,
  listMembers,
  listPledgeEvents,
  listTierTitles,
  memberFrom,
  tierTitlesFrom,
  tierPricesFrom,
  setPatreonClient,
  resetPatreonClient,
  httpClient,
  USER_AGENT
};
