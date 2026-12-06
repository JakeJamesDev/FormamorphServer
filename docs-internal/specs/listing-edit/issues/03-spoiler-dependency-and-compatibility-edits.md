# 03: Spoiler, dependency and compatibility edits through Submit

Status: ready-for-human
Blocked by: 02
Recommended model: Claude Sonnet 5.5 (`claude-sonnet-5-5`)
Reasoning effort: medium
Model rationale: Sonnet by rule: a medium ticket with a named in-repo example, the update route after ticket 02, and a result the gates check through the side-edit and linked-content tests and the parity table.

## What to build

The spoiler route, the required-dependencies route and the compatibility route each send a **Listing edit** with one part to Submit. They no longer decide hold or apply themselves. An author gets the same replies as before, held or live.

See "The module's interface" and "What stays where" in the spec. The changelog routes belong to ticket 04.

## Acceptance criteria

- [x] None of the three routes asks if the edit holds, and none calls the Pending update model's merge. (grep of `src/controllers`: only the changelog routes still match `holdsEdit` and `PendingUpdate.submit`)
- [x] Each route keeps its request checks and its reply shape: the approved values, with the pending payload when Held. (parity rows read the replies; the side-edit tests pass unchanged)
- [x] A changed set of required dependencies raises the Revision once. A spoiler or compatibility edit does not raise it and does not move the update date. (`raise the Revision once for a changed dependency set only…`)
- [x] An id that no longer names a listing drops out of a dependency or compatibility list on both paths. (`drop an id that no longer names a listing, live and through approval`, dependencies; compatibility shares the same `existingIds` line)
- [x] None of the three routes runs the update route's four after-effects. (`run none of the update route's after-effects: a rejected listing stays rejected`; the routes no longer call anything beyond Submit)
- [x] The parity table from ticket 02 gains a row for each of the three parts. (`the spoiler route`, `the dependencies route`, `the compatibility route`)
- [x] The side-edit and linked-content tests pass unchanged. A test that needs an edit to pass is reported to the spec session as a finding, and work stops until it is answered. (no existing test edited)
- [x] A mutation check is recorded: a compatibility edit made to raise the Revision turns a test red. (`World.touch` added after the compatibility write in the apply: 3 tests red, the revision test and both compatibility parity rows; reverted)
- [x] The full suite time is reported before and after. (before 102.4 s with 6 load failures, after 130.5 s with 11 load failures; see Landed)

## Landed

**Not verified**

- Full suite time: other sessions ran at the same time, so both runs are noisy. Before: 102.4 s on the main checkout at `7b3b498`, 6 failed tests. After: 130.5 s, 11 failed tests, all in files this ticket does not touch (contest, hidden gems, budgets, supporter, watermark). Those six files pass alone in 67 s. The 28 s run of the parity file ran slower than its 6.8 s first run for the same reason.

**For you**

- None.
