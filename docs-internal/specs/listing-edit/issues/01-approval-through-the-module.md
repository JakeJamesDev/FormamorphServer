# 01: Approval through the Listing edit module

Status: ready-for-human
Blocked by: None (can start immediately)
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: high
Model rationale: High by rule: it changes how a listing's content and thumbnail are replaced. File moves run inside the transaction (R1), and a wrong order or a missed move-back loses a file in a way the existing tests do not show.

## What to build

A new **Listing edit module** holds the one apply, and approval of a **Pending update** runs through it. A mod's approval writes the same rows and files as today. The one visible change is B3: an approval whose files cannot move now fails whole, and the Pending update stays so the mod can try again.

See "The one apply", ruling R1 and "Behavior changes" in the spec. Those sections are the contract. Submit, Holds and Changelog entry ids are not part of this ticket.

## Acceptance criteria

- [x] The module has an Approve entry point that takes a listing id and returns the new row, or nothing when no Pending update waits. The review routes call it, and the Pending update model no longer applies an update itself. `ListingEdit.approve` in `src/models/ListingEdit.js`; `reviewController.approve` calls it; `PendingUpdate.approve` is gone.
- [x] The apply is one function that takes an edit as a value, with its files already staged. Approve builds that value from the held row. Nothing in the apply reads the Pending update. `apply(world, edit)`; read in the diff.
- [x] The apply runs the spec's seven steps in one transaction, in the spec's order. Steps 1 and 3 are one write through the existing row writers. One `World.update` after the dependency replace (ruling 2); read in the diff; `pendingUpdates.test.js` "applies every field and both files, raising the revision once" green.
- [x] The apply takes mark picks as a value. Only Approve reads and discards the held picks. `listingEdit.test.js` asserts live and held picks after the failure and after the retry; a mutation passing `[]` went red.
- [x] The staged thumbnail moves first and the staged content last, both inside the transaction. The replaced thumbnail is deleted after the commit. `moveFiles` inside `apply`; delete after the outer transaction; `listingEdit.test.js` asserts the old thumbnail stays after the failure and goes after the retry.
- [x] When the content move fails, the thumbnail moves back to its staged name, the rows roll back, and the request fails. `listingEdit.test.js` "changes nothing, keeps the Pending update, and applies once the cause is gone".
- [x] After a failed approval the Pending update still waits with both held files in the pending directory. A second approval succeeds once the cause is gone. Same test.
- [x] A module-level test proves the two lines above with real scratch directories and no mock file store: a directory at the live content name blocks the move. It asserts the rows, the live thumbnail and the old thumbnail are unchanged. Same test, on the suite's scratch `STORAGE_ROOT`.
- [x] The existing test for a held file gone before approval passes unchanged. `pendingUpdates.test.js` "applies nothing when a held file is missing"; the pre-check stays (ruling 3).
- [x] Two approvals of one listing at the same time still apply once. `listingEdit.test.js` "apply it once": one 200, one 409, one Revision raise. It proves the behavior only: requests cannot interleave inside the synchronous transaction, so removing the claim guard alone keeps it green.
- [x] No existing test file changes, apart from a test that pins B3's old answer. A test that needs any other edit to pass is reported to the spec session as a finding, and work stops until it is answered. `git diff 23fdd51 --stat -- tests` shows only the new `tests/listingEdit.test.js`; no test pinned B3's old answer.
- [x] A mutation check is recorded for the old-thumbnail delete and for the thumbnail move-back: each is broken once, a test goes red, and the source is restored. Delete off: `listingEdit.test.js` and `pendingUpdates.test.js` "applies every field and both files" red. Move-back off: `listingEdit.test.js` red. Both restored.
- [x] Internal docs that describe approval match B3. No `docs-internal/` file outside the spec describes the approval file path; nothing to change.
- [x] The full suite time is reported before and after. Before: 99.5 s, all green. After: 125.1 s and 111.3 s in two gate runs, each red only on 5 s timeouts in image, budget and window tests that pass alone. Another process held the CPU in both runs.

## Landed

**Not verified**

- The after-suite time on a quiet machine. Both gate runs overlapped heavy load from other processes, so the slowdown is not attributed to this change. The changed files run in 31 s alone.

**For you**

- Nothing for a player to judge: a mod's approval answers as before. A failed file move now answers 500, and the update stays in the review queue.
