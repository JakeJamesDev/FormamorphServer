/**
 * Where mail comes from, where its links point, and how much of it one account may ask for.
 *
 * The sender and the site are environment values with a default, because a development box has no mail
 * keys and still has to build a link somebody can read. The AWS keys are deliberately not re-exported:
 * the transport is the only thing that ever needs them, and a key that reaches nothing else cannot be
 * logged by accident.
 */

const { HOUR_MS } = require('./time');

/** The sender on the domain SES signs for. A mail from any other address is refused by SES. */
const MAIL_FROM = process.env.MAIL_FROM || 'Formamorph <account@mail.formamorph.ai>';

/** Where a reply to a mail goes. Unset leaves the header off, so a reply goes back to the sender. */
const MAIL_REPLY_TO = process.env.MAIL_REPLY_TO || undefined;

/** The site the links open. Trailing slash trimmed, so a link is never built with two. */
const SITE_URL = (process.env.SITE_URL || 'https://formamorph.ai').replace(/\/+$/, '');

/**
 * How much verification mail one account may cause, and over what window.
 *
 * An inbox is protected by bounding the account rather than the address, because an address can only be
 * mailed by the one account holding it — the unique index sees to that — so a budget on the account is
 * already a budget on the inbox. Keying on the address instead would let anyone spend a stranger's
 * budget by repeatedly trying to claim their address, which is the opposite of the point.
 *
 * Five is what somebody who genuinely lost the mail needs, and far short of what burying an inbox takes.
 * Held in the limiter's memory store and nowhere else, so no address is written down to enforce it.
 */
const MAIL_LIMIT = 5;
const MAIL_WINDOW_MS = HOUR_MS;

/**
 * How much reset mail one name may cause, and over what window.
 *
 * This budget cannot follow the account the way the one above does: the reset request is public, so all
 * the limiter has to key on is the email or username the request typed. That is deliberate rather than a
 * shortcut — resolving the name to an account first would put a request naming a member and a request
 * naming a stranger in different buckets, and the fourth try would then answer differently depending on
 * whether the name is real. The identical answers exist to deny exactly that, so the bucket is the typed
 * name, folded, and an account reachable by two names is worth two buckets.
 *
 * Three is well past what somebody who lost the mail needs, and the window is the life of the link, so a
 * budget can never bury an inbox in links that all still work.
 */
const RESET_LIMIT = 3;
const RESET_WINDOW_MS = HOUR_MS;

/** SES message tags each mail carries: its mail-log row id, and its kind. */
const MAIL_ID_TAG = 'mail_id';
const MAIL_KIND_TAG = 'mail_kind';

/** The header EventBridge's connection sends the webhook secret in. */
const SES_EVENTS_SECRET_HEADER = 'X-SES-Events-Secret';

/** The shared secret SES events must carry. Empty refuses every event. */
const sesEventsSecret = () => process.env.SES_EVENTS_SECRET || '';

/** The days the bounce and complaint rates cover. */
const RATE_WINDOW_DAYS = 7;

/** Fewer mails than this in the window leave the rates unmeasured: one bounce in ten mails is noise. */
const MIN_RATE_VOLUME = 200;

/**
 * Each rate as parts per 10,000: where admins are alerted, and where Amazon reviews and may pause the
 * account. The bounce rate counts hard bounces only.
 */
const RATE_LIMITS = {
  bounce: { alert: 250, review: 500, pause: 1000 },
  complaint: { alert: 5, review: 10, pause: 50 }
};

/** Internal setting: the last SES account read, `{ enforcementStatus, sendingEnabled, sentLast24Hours, max24HourSend, checkedAt }`. */
const MAIL_SES_ACCOUNT = 'mail_ses_account';

/** Internal setting: which mail alerts have gone out, `{ status, bounce, complaint }`; `status` is the alerted state or null. */
const MAIL_ALERTS = 'mail_alerts';

module.exports = {
  MAIL_FROM,
  MAIL_REPLY_TO,
  SITE_URL,
  MAIL_LIMIT,
  MAIL_WINDOW_MS,
  RESET_LIMIT,
  RESET_WINDOW_MS,
  MAIL_ID_TAG,
  MAIL_KIND_TAG,
  SES_EVENTS_SECRET_HEADER,
  sesEventsSecret,
  RATE_WINDOW_DAYS,
  MIN_RATE_VOLUME,
  RATE_LIMITS,
  MAIL_SES_ACCOUNT,
  MAIL_ALERTS
};
