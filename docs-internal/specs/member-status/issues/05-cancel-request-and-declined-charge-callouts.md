# 05: Callouts for cancel requests and declined charges

Status: ready-for-human
Blocked by: 04
Recommended model: Claude Sonnet 5.5 (`claude-sonnet-5-5`)
Reasoning effort: medium
Model rationale: Sonnet by rule: both Callouts copy `cancellations_rise`, with the same multiple and minimum, and the weekly Callout tests check each limit.

## What to build

The weekly Summary raises `cancel_requests_rise` when the week's cancel requests are more than 2 times the week before and at least 3. It raises `declined_charges_rise` under the same rule for declined charges. The owner's weekly report task sends a push for each.

Both read the Pledge event totals through ticket 04's read. See "Callouts" in the spec.

## Acceptance criteria

- [x] `cancel_requests_rise` is raised with the week's count as its value and 2 times the week before as its limit. Verified: `raises more than twice the week before` (value 5, limit 4).
- [x] `declined_charges_rise` is raised under the same rule on declined charges. Verified: same test, `declined` case.
- [x] Each has a test at its limit and a test just under it. Each has a test at 2 events against 0, which raises nothing. Verified: `raises nothing at exactly twice`, `below twice`, `at 2 events against 0`, plus `raises at the minimum of 3`.
- [x] Neither is raised when either week has a null count. Verified: `earlier week is null` and `week is null`; the null guard removed turned both red.
- [x] Both limits live with the other Callout limits. Verified: `cancelRequestsRise`, `declinedChargesRise` in `CALLOUT_LIMITS`.
- [x] `cancellations_rise` does not change. Verified: `summaryWeeklyTrends` passes unchanged.
- [x] The tests seed the database, build the weekly Summary, and read its Callouts. Verified: reconcile seeds, `buildSummary('weekly')` reads.
- [x] The internal server doc lists the two codes with their limits. Verified: `docs-internal/server.md`, Pledge event Callouts.

## Landed

Spec ruling 17: a week the last read covers in part still compares. Test: `still raises when the last read ended inside the week`.

**Not verified**: none.

**For you**: none.
