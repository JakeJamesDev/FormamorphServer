# Spec: Listing Edit

Status: done
Status note: Closed 2026-12-06. Tickets 01 to 04, last landing 16e1060. Review: spec text corrected; one unused helper and one doc line fixed in 389233f; 2 gaps deferred to Open Items. Closed red on time under load (2 tests in 2 files, 117.8 s beside the review); those files pass alone. Not deployed.
Spec session: listing-edit — spec

## Problem Statement

A **Listing edit** has two implementations, and they do not agree.

- The update route writes a live edit by hand: files first, then each table, with no transaction.
- Approval of a **Pending update** applies the same edit a second way, in one transaction, with a safe file order.
- Four rules exist in both places: a thumbnail clears the Stand-in flag, an edit to a field, the content or the dependency set raises the **Revision**, mark picks follow the content, and visibility and Compatibility never raise the Revision.
- The copies already drifted once. The live path deleted the old thumbnail before it stored the new one, and a refused image left the listing without art. That defect is fixed, but the cause is still there.
- A live edit that fails part-way can leave a new file with no row, or some tables written and others not.
- Six routes each decide "hold or apply" for themselves: update, spoiler, required dependencies, compatibility, and the three changelog routes.

A maintainer who changes one apply rule must find and change it twice, and a miss shows only in production.

## Solution

A new **Listing edit module** takes every edit to an existing listing through one entry point. It decides if the edit is held or applied, and one apply serves both a live edit and an approval.

| Part | What it holds |
|---|---|
| 🎛️ Routes | Read and check the request. Shape the reply. The update route keeps its four after-effects. |
| 📦 Listing edit module | Hold or apply. Staging files. The one apply: transaction, Revision rule, Stand-in flag, mark picks, file order, cleanup. |
| 🗄️ Pending update model | The held row: merge, claim, drop, queue, payload. |

Authors, players, staff and the client see the same replies as before. Three failure cases get safer; they are listed under Behavior changes.

## User Stories

1. As an author, I want an edit to my listing to answer exactly as before, so that the refactor never reaches me.
2. As an author whose edit skips review, I want it to apply at once, so that players get my fix now.
3. As an author under review, I want my edit to join my Pending update, so that the approved version stays live until a mod decides.
4. As an author with a Pending update, I want every later edit to join it, so that its approval never overwrites a newer edit.
5. As an author, I want a refused thumbnail to leave my old one in place, so that my listing never loses its art.
6. As an author, I want a refused or failed edit to change nothing, so that my listing is never half-written.
7. As an author, I want my old thumbnail removed only after the new one is live, so that the listing always has one.
8. As an author, I want a new thumbnail to clear the Stand-in flag, live or approved, so that clients draw my art.
9. As an author of a world, I want new content to replace my mark picks, live or approved, so that picks never point into old content.
10. As an author, I want a spoiler, dependency, compatibility or changelog edit to hold or apply by the same rule as a full update, so that review treats all my edits alike.
11. As an author, I want a held side edit to answer with the pending values beside the approved ones, so that I see what waits.
12. As an author of a rejected listing, I want my update to send it back to the queue, so that a mod sees my fix.
13. As an author of a quarantined listing, I want my first update to extend the deadline, so that a late fix is not deleted.
14. As a player, I want a listing's content replaced in one step, so that a download never reads a half-written file.
15. As a player, I want the Revision to rise only when what I install changed, so that my copy is not flagged for nothing.
16. As a player, I want a visibility or Compatibility change to leave the Revision alone, so that my copy stays current.
17. As a player, I want a changed set of required dependencies to raise the Revision, so that my copy learns of it.
18. As a mod, I want an approval to write exactly what the same edit writes live, so that review changes when an edit lands and nothing else.
19. As a mod, I want an approval whose files cannot move to fail whole, so that I never approve a listing into a broken state.
20. As a mod, I want a failed approval to leave the Pending update waiting, so that I can try again.
21. As staff editing another author's listing, I want my edit to apply at once and leave the author's Pending update untouched, so that moderation never rewrites what waits for review.
22. As an admin, I want a submission that would pass the Review cap refused before the body parse, as today, so that the cap still protects the disk.
23. As an admin, I want a failed edit to leave no file behind, so that the Storage report counts only real files.
24. As an admin, I want an Auto-approval logged as before, so that mods can spot-check it.
25. As a maintainer, I want each apply rule in one place, so that I change it once.
26. As a maintainer, I want one place that decides hold or apply, so that a seventh edit route cannot get it wrong.
27. As a maintainer, I want the live path and approval to share the transaction and the file order, so that they cannot drift again.
28. As a maintainer, I want routes to hold only request checks and reply shapes, so that I can read the edit rules without HTTP code.
29. As a test author, I want one table that sends the same edit live and through approval and compares the results, so that parity is proved, not assumed.
30. As a test author, I want to reach a file failure without a mock file store, so that the rollback is tested against real directories.

## Implementation Decisions

Rulings from the discussion:

| # | Ruling |
|---|---|
| Q1 | The module owns all six edits: update, spoiler, required dependencies, compatibility, and the three changelog routes. |
| Q2 | A live edit stages its files in the pending directory, then runs the same apply as approval. |
| Q3 | The thumbnail order defect was fixed ahead of this spec, in 1083ece. Its two tests are acceptance cases here. |
| Q4 | **Listing edit** is a glossary term. |
| Q5 | Resubmission, the Quarantine extension, the `listing_auto_approved` entry and the publish Signal stay in the update route, and run after any outcome. Side edits still do none of them. |
| Q6 | A live edit is all-or-nothing, in one transaction. |
| Q7 | A store that owns a listing's row and files for publish and removal is a separate effort. |
| Q8 | One interface design, below. |
| Q9 | Tests enter through HTTP. Only file-failure cases call the module directly. |
| R1 | Files move inside the apply transaction, thumbnail first and content last. If the content move fails, the module moves the thumbnail back to its staged name, then the rows roll back. |
| R2 | A live edit never writes to the listing's Pending update: not its row, not its held files, not its held mark picks. |
| R3 | The changelog routes stay in Q1. The module answers which entry ids an edit acts on, so those routes never ask if the edit holds. |
| R4 | Submit stages first, then reads the listing again and decides hold or apply in the same synchronous section as the apply. |

R1 to R4 come from an adversarial review and a mediator's check of each claim, on 2026-12-06.

Rulings for ticket 01:

- The module sits beside the Pending update model. The apply takes the edit as a value with staged file names only, and the listing row read in the same transaction.
- The code order is dependencies, then the one row write, then the mark picks. That is the spec's order, because steps 1 and 3 are one write that needs "the set changed".
- The check that every held file exists stays, before the claim. A lost held file is the common failure, and it then fails before any file moves, without the move-back.
- A failed approval goes to the error handler and answers 500, like the missing-file case. No new status or body.

Rulings for ticket 02:

- Every Submit outcome, Empty included, carries the hold decision from its fresh read. The update route logs `listing_auto_approved` from that decision, so the log follows B5. An Empty outcome still logs, as today.
- The update route's other three after-effects still read their "before" values from the route's own first read.
- A listing that is gone at Submit's fresh read: Submit deletes its staged files, and the route answers 404 with the body of its own not-found check.
- The hold rule and the pending payload helper leave the review util in this ticket. The side-edit routes call the module's versions with no behavior change, and tickets 03 and 04 then send those routes through Submit.
- A live edit with content on a Kind that is not a world clears the live mark picks through the apply, as approval does. Such a listing has none.

Rulings for ticket 04:

- "The routes do not read the entry again" covers what Submit wrote. A held edit's reply needs the approved entry, which Submit does not write, so the route reads that row itself. This matches the update route, which answers a Held outcome from its own read of the approved values.
- A held changelog reply stays byte-equal to today's. The route takes the pending payload, and the sent entry of a held create, from the outcome.
- Submit takes changelog operations as a list. Its outcome carries `entries`, one per operation, in the operations' order.

### The module's interface

Four entry points. The module also exports the three outcome names and the error that Submit throws when the listing is gone.

**Submit** takes the listing id, the editor, and one Listing edit. It takes the id because it reads the row again. The edit may hold any of these parts:

- fields: name, description, tags, models, model license, app version, format
- a thumbnail and content, as the request sent them
- mark picks, read only with content
- visibility
- required dependencies, compatibility, the spoiler flag
- changelog operations

It returns one outcome:

| Outcome | Meaning | The route then |
|---|---|---|
| Applied | The listing changed. Carries the new row. | Answers with the listing. |
| Held | The edit joined the Pending update. Carries the pending payload. | Answers with the approved values and the pending payload. |
| Empty | The edit held no part. Nothing was written. | Answers as today for an edit that changes nothing. |

A refusal the file checks raise, such as a bad image type or content past the size cap, leaves nothing written and no file behind. The route maps it to the same status as today.

- For a changelog operation, Submit makes a create's entry id on both paths and takes the entry date under one name. Its outcome carries one entry per operation, in the operations' order: the stored row when Applied, the sent operation when Held.
- A Held Submit deletes the held files that its merge replaced, as today.

**Approve** takes a listing id. It applies the Pending update and returns the new row, or nothing when none waits. It moves here from the Pending update model.

**Holds** takes the listing and the editor and answers if an edit would be held. The Review cap gate uses it before the body parse. The rule itself does not change.

**Changelog entry ids** takes the listing and the editor. It answers the entry ids this editor's edit acts on: the approved ones, plus held creates and minus held deletes when the edit would be held. The changelog routes use it for the entry cap and the 404, in today's check order.

### The one apply

Submit stages its files first. Then, with no await in between, it reads the listing row again, decides hold or apply, and runs the merge or the apply. The Supporter-only flag, the content target and the replaced thumbnail come from that read.

Both Submit and Approve end in the same apply. In one transaction, in this order:

1. Write the fields. A thumbnail sets its file name and clears the Stand-in flag.
2. Replace required dependencies, and note if the set changed.
3. Raise the Revision and the update date when the edit carries any field, content, or a dependency set that differs. A thumbnail counts as a field, and so does a value equal to the stored one. At most one raise.
4. Set the mark picks when content came. The apply takes the picks as a value: the request's for a world's live edit, the held ones for an approval. Only Approve reads and discards held picks.
5. Set visibility, the spoiler flag and compatibility. None of them raises the Revision.
6. Replay the changelog operations.
7. Move the staged thumbnail to its live name. Move the staged content over the live content.

After the commit, delete the replaced thumbnail.

- An id that no longer names a listing drops out of a dependency or compatibility list. Approval does this today; a live edit now does too, with no visible effect, because the route has already checked the ids.
- Steps 1 and 3 are one write through the existing row writers. The apply adds no new writer.
- The content move is the last step because it overwrites. If it fails, the thumbnail moves back to its staged name before the rows roll back.
- On any failure, a live edit's staged files are deleted. A failed approval leaves both held files in the pending directory, so it can be retried.
- Supporter-only content moves into the Supporter-only directory, as today.

### What stays where

- **Routes** keep every request check: the right to edit, the contest lock, the Kind checks, the Bundled world and license gates, the linked-content checks, and each changelog route's own checks. They keep their reply shapes.
- **The update route** keeps its four after-effects (Q5), in today's order, after any outcome, Empty included.
- **The changelog routes** keep their body checks and their check order: a missing entry answers 404 before the body is checked.
- **The Pending update model** keeps the held row: merge, claim, drop, queue, files of an author, and the payload. Routes stop calling its merge directly.
- **The route-level gates** do not change: sign-in, terms, Address pause, budget, editor, Review cap, parser.

### Behavior changes

| # | Change | Before | After |
|---|---|---|---|
| B1 | A live edit that fails part-way | Some tables or files could stay written | Nothing changes |
| B2 | How live content is replaced | Written in place | One atomic move |
| B3 | An approval whose files cannot move | Rows committed, error logged, answer 200 | Rows rolled back, Pending update stays, the request fails |
| B4 | Files of a failed live edit | A new thumbnail could stay on disk | Deleted |
| B5 | When hold or apply is decided | Before the files are written, from a row read earlier | After staging, from a fresh read |

No other reply, status, row or file changes.

### Suggested order

1. Build the module around Approve: move approval in and extract the apply. Only B3 changes.
2. Send the update route's live path through staging and the apply. B1, B2 and B4 land here, with the parity tests.
3. Send the five side edits through Submit. Changelog entry ids lands here. The hold-or-apply rule moved into the module in step 2, and Submit's outcome carries the pending payload.

## Testing Decisions

A good test here asserts what a caller can see: the reply, the listing's rows, its Revision, its mark picks, and the files on disk. It never asserts the order of the module's inner steps.

- **Existing tests are the proof of equal behavior.** The pending update, side edit, changelog, linked content, Review cap, review queue and mark pick tests all enter through HTTP and stay as they are. A test that needs an edit to pass is a finding, and work stops until it is discussed. B3 is the one expected exception, if a test pins the old answer.
- **Parity table, through HTTP.** For each edit part and a mixed edit, send the same edit twice: once where it applies at once, once where it is held and then approved. Compare the listing row, Revision, Stand-in flag, mark picks, dependencies, compatibility, visibility and files. The update date and file names are excluded.
- **The two thumbnail tests from 1083ece** stay and must pass at every step.
- **Staff edit beside a Pending update, through HTTP.** A staff edit with content and mark picks applies, and the author's Pending update, held files and held picks are unchanged.
- **A held file gone before approval** stays the existing HTTP test.
- **File-failure cases, at the module's interface.** They use the real scratch directories and no mock file store. The case is a content move that fails after the thumbnail moved, for Submit and for Approve, obstructed by a directory at the live content name. Each asserts that the rows, the live thumbnail and the old thumbnail are unchanged. A live edit leaves no staged file. An approval keeps both held files and succeeds once the obstruction is removed.
- **Changelog check order, through HTTP.** A missing entry with a bad body still answers 404, held and live.
- **B5 has no test.** Its window needs the review setting, the author's trust or the listing's state to change during one request.
- **Mutation checks.** For each of the four shared rules and for the old-thumbnail delete, break the rule once and confirm that a test goes red.
- **Timing.** Each step reports the full suite time before and after. A slower run is a finding.

## Out of Scope

- Publishing a new listing, and its file cleanup on failure.
- Removing a listing: the delete route, the Quarantine sweep and Erasure.
- Reading a submission per Kind. The update route keeps its checks.
- Supporter-only flags and schedules.
- Rejection and discard of a Pending update, apart from their calls moving with the model.
- Any change to who is held, to the Review cap, or to the four after-effects.
- A sweep for staged files that a crash leaves in the pending directory. A crashed live edit can now leave one there, and the Storage report and backups count it.
- Any change to what an empty update does.
- Any other defect found on the way. It gets named and waits for its own decision.

## Further Notes

- One watermark test timed out at 5 s in two full runs on 2026-12-06 and passed alone. It is not part of this work, but a full-suite gate can trip on it.
- The riskiest step is step 2. The update route's reply reads the listing after the write, and its after-effects read values from before it.
- Two small things in the update route were seen and left: a suspended-account check that the sign-in gate already covers, and a second right-to-edit check after the route-level one.
- An empty update by the author still resubmits a rejected listing, extends the Quarantine, logs, and records the Signal. A run on 2026-12-06 showed it. Seen and left.
- On Windows, a move over a content file fails with `EPERM` while a download reads it. Under R1 that is a failed request with nothing changed. Linux production is not affected. A test that downloads and edits at the same time can trip on it.
- A commit that fails after the content move would leave new content under an old row. SQLite makes this very unlikely, and no step can undo an overwrite.

## Open Items

- 2026-12-06: the update route reads the review setting a second time for the `listing_auto_approved` entry, after Submit's awaits. A setting change in that window gives a wrong or missing audit entry. `src/controllers/worldController.js:995`
- 2026-12-06: the changelog routes do not map the listing-gone error to 404, as the other routes do. No request can reach it today, because Submit has no await before its fresh read when the edit has no file. `src/controllers/changelogController.js:113`
