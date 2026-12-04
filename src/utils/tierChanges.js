const { changeKind } = require('../config/tierHistory');

/**
 * The net change of each Spend subject over a run of Tier change rows: the Tier before its first change,
 * the Tier after its last, and the cause of its last. A subject that ends where it started is left out.
 *
 * @param {Object[]} rows - Tier change rows, oldest first
 * @returns {Array<{ subject: string, kind: string, tierBefore: string|null, tierAfter: string|null,
 *   tierBeforeLast: string|null, pledgeStartBefore: string|null, changedAt: string }>} `tierBeforeLast` is the
 *   Tier just before the last change. One entry per subject that changed.
 */
const netChanges = (rows) => {
  const bySubject = new Map();
  for (const row of rows) {
    const first = bySubject.get(row.subject)?.first || row;
    bySubject.set(row.subject, { first, last: row });
  }

  return [...bySubject.values()].flatMap(({ first, last }) => {
    const kind = changeKind(first.tier_before, last.tier_after, last.cause);
    return kind ? [{
      subject: last.subject,
      kind,
      tierBefore: first.tier_before,
      tierAfter: last.tier_after,
      tierBeforeLast: last.tier_before,
      pledgeStartBefore: last.pledge_start_before,
      changedAt: last.changed_at
    }] : [];
  });
};

module.exports = { netChanges };
