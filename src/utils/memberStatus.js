/** The Member status: the one place that derives it from a member's Patreon fields. */

const ACTIVE = 'active';
const PENDING_CANCEL = 'pending_cancel';
const DECLINED = 'declined';
const FORMER = 'former';
const FREE = 'free';

/**
 * The Member status of one member. The rules apply in this order.
 *
 * @param {{ patronStatus: string|null, nextPaymentCents: number|null, gifted: boolean }} member - Raw fields
 * @returns {'active'|'pending_cancel'|'declined'|'former'|'free'} The status
 */
const memberStatusOf = ({ patronStatus, nextPaymentCents, gifted }) => {
  if (!patronStatus) return FREE;
  if (patronStatus === 'declined_patron') return DECLINED;
  if (patronStatus === 'former_patron') return FORMER;
  if (patronStatus === 'active_patron' && nextPaymentCents === 0 && !gifted) return PENDING_CANCEL;
  return ACTIVE;
};

/**
 * A member as the client read it, with its status and Paid-through date in place of the raw fields.
 * The next payment amount goes no further than this.
 *
 * @param {{ patreonUserId: string, tierIds: string[], pledgeStart: string|null, patronStatus: string|null,
 *   nextPaymentCents: number|null, gifted: boolean, nextChargeDate: string|null }} member - A client member
 * @returns {{ patreonUserId: string, tierIds: string[], pledgeStart: string|null, status: string,
 *   paidThrough: string|null }} The parsed member
 */
const parsedMember = ({ patreonUserId, tierIds, pledgeStart, ...fields }) => {
  const status = memberStatusOf(fields);
  return {
    patreonUserId,
    tierIds,
    pledgeStart,
    status,
    paidThrough: status === PENDING_CANCEL ? fields.nextChargeDate ?? null : null
  };
};

module.exports = { ACTIVE, PENDING_CANCEL, DECLINED, FORMER, FREE, memberStatusOf, parsedMember };
