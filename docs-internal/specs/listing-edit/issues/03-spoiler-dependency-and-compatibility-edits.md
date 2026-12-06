# 03: Spoiler, dependency and compatibility edits through Submit

Status: ready-for-agent
Blocked by: 02
Recommended model: Claude Sonnet 5.5 (`claude-sonnet-5-5`)
Reasoning effort: medium
Model rationale: Sonnet by rule: a medium ticket with a named in-repo example, the update route after ticket 02, and a result the gates check through the side-edit and linked-content tests and the parity table.

## What to build

The spoiler route, the required-dependencies route and the compatibility route each send a **Listing edit** with one part to Submit. They no longer decide hold or apply themselves. An author gets the same replies as before, held or live.

See "The module's interface" and "What stays where" in the spec. The changelog routes belong to ticket 04.

## Acceptance criteria

- [ ] None of the three routes asks if the edit holds, and none calls the Pending update model's merge.
- [ ] Each route keeps its request checks and its reply shape: the approved values, with the pending payload when Held.
- [ ] A changed set of required dependencies raises the Revision once. A spoiler or compatibility edit does not raise it and does not move the update date.
- [ ] An id that no longer names a listing drops out of a dependency or compatibility list on both paths.
- [ ] None of the three routes runs the update route's four after-effects.
- [ ] The parity table from ticket 02 gains a row for each of the three parts.
- [ ] The side-edit and linked-content tests pass unchanged. A test that needs an edit to pass is reported to the spec session as a finding, and work stops until it is answered.
- [ ] A mutation check is recorded: a compatibility edit made to raise the Revision turns a test red.
- [ ] The full suite time is reported before and after.
