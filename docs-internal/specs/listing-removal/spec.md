# Spec: Listing Removal

Status: done
Status note: Closed 2026-12-21. Tickets 01–04, last server landing e0c2b68, client landing 4fc0be9 in Formamorph. Review: one lock regression in the comment delete fixed in 923faf4; spec text corrected. Closed red on time under load (20 tests in 12 files, 183.9 s); those files pass alone. Deployed 2026-12-22 (`8375927`).
Spec session: listing-removal — spec

Uses the GLOSSARY.md words **Listing removal**, **Listing edit**, **Pending update**, **Quarantine**, **Erasure**, **Report** and **Supporter-only**. Comes from the 2026-12-21 architecture review, candidate 1. The Formamorph client changes only the text of one notice. The rest is server work.

## Problem Statement

A listing is removed in three places: the delete route, the Quarantine sweep and Erasure. Each place has its own steps, and they disagree.

| Path | Order | Flags open Reports as gone | Knows if it removed the row |
|---|---|---|---|
| Author's own delete | Files, then row | ✅ Listing and its comments | ❌ |
| Staff takedown | Files, then row | ❌ | ❌ |
| Quarantine sweep | Files, then row | ❌ | ❌ |
| Erasure | Rows, then files | ❌ | One transaction |

Staff and players see these faults:

- An open Report on removed content looks live in the queue. It offers a **View** button that leads nowhere.
- Two overlapping sweeps log the same removal twice. A scratch test on 2026-12-21 showed this.
- When the content file can't be deleted, the delete route answers an error and the listing stays. When the cached copies can't be listed, it answers an error although the listing is gone. Other failed file deletes are logged without the listing's ID.
- The app says "Its author deleted it" for every flagged Report. That is true only for an author's own delete.

A staff delete of one comment has the first fault too.

## Solution

One **Listing removal** module removes listings. All three paths use it.

- The row goes and the Reports are flagged in one transaction. The files go after it commits.
- When a listing, a comment or a profile goes, its open Reports are flagged as gone, whoever removed it.
- The module tells the caller which listings this call removed, so each removal is logged once.
- A file that cannot be deleted is logged. The removal still succeeds.
- A schema step flags old open Reports whose target is already gone.
- The app uses neutral text for a flagged Report.

## User Stories

1. As staff, I want a Report on a listing that staff took down to show as gone, so that I don't follow a dead link.
2. As staff, I want a Report on a comment to show as gone when its listing is taken down, so that the queue is correct.
3. As staff, I want the same after a Quarantine deadline removes the listing, so that the cause doesn't matter.
4. As staff, I want the same after an Erasure removes the listing, so that an account that leaves doesn't leave live-looking Reports.
5. As staff, I want Reports on an erased account's deleted comments on other listings to show as gone, so that they match the thread.
6. As staff, I want Reports on an erased account's profile to show as gone, also when its content was kept, so that I know the profile is not there.
7. As staff, I want Reports on content that an Erasure kept to stay live, so that I can still open and judge that content.
8. As staff, I want a Report on a comment that staff deleted to show as gone, so that one rule covers every comment delete.
9. As staff, I want an author's own delete to flag Reports as today, so that nothing is lost.
10. As staff, I want a flagged Report to stay open with its snapshot, so that I can still act on the account.
11. As staff, I want to resolve a flagged Report as today, so that its reporters get their answer.
12. As staff, I want the flagged Report's text to name no cause, so that I don't blame an author for a sweep or a takedown.
13. As staff, I want old Reports with a missing target repaired at the deploy, so that I don't check them by hand.
14. As staff, I want resolved Reports left unchanged, so that the history stays as it was.
15. As staff, I want one audit entry for each removed listing, so that the log counts real removals.
16. As staff, I want the audit entries to keep today's actions, actors and snippets, so that the log reads the same.
17. As a reporter, I want an answer after the content is gone, so that my Report isn't forgotten.
18. As an author, I want my delete to succeed when a file can't be deleted, so that I don't see an error for a listing that is gone.
19. As an author, I want a failed database write to leave my listing complete, with its files, so that I can try again.
20. As an author, I want my listing's Pending update and its files to go with it, as today, so that nothing of it stays.
21. As an author, I want cached copies of my Supporter-only listing removed with it, as today, so that no private copy stays.
22. As an author whose Quarantine staff release at the last moment, I want the sweep to leave my listing alone, so that a release holds.
23. As a player, I want the catalog to never show a listing after its Quarantine deadline, as today, so that hidden content doesn't return.
24. As a player who deletes a listing twice, I want the second request to answer `404`, so that the answer is true.
25. As a player who asks for Erasure, I want the whole account erased or untouched, as today, so that a failure leaves no half state.
26. As the owner, I want a failed file delete in the server log with the listing's ID and the file name, so that I can find the stray file.
27. As the owner, I want one failed listing not to stop the sweep, as today, so that the others still go.
28. As a maintainer, I want one module for the removal steps, so that a new kind of file is added in one place.
29. As a maintainer, I want no controller to import another controller to flag Reports, so that the sweep and Erasure can flag them too.
30. As staff, I want Reports on a merged-away profile to show as gone at once, so that I don't follow a dead link.
31. As a test author, I want the removal rules tested at one interface, so that each caller needs only a few wiring tests.

## Implementation Decisions

### The module

A new **Listing removal** module takes one or more listing IDs. It has two halves. There is no call that runs both, because each caller writes its audit entry between them.

| Part | What it does |
|---|---|
| **Remove rows** | Synchronous. Runs in its own transaction, or inside the caller's. Returns the rows that this call removed and the files to delete. |
| **Remove files** | Runs after the commit. Takes what Remove rows returned. Never throws. |

**Remove rows**

- It reads the Pending update files before the row goes, because the Pending update cascades with the row.
- The file names and the Supporter-only flag come from the row that it deletes, not from an earlier read.
- It deletes the listing row. Comments, likes and changelog entries cascade, as today.
- It flags open Reports on the listing, and open Reports whose recorded parent is the listing.
- A listing whose row was already gone is not in the result. It gives no files and flags nothing.
- An error in any step rolls back all of them. No file is touched.
- Its transaction takes the write lock at the start. It then waits while the Discord bot writes, and doesn't fail at once. The in-memory test database can't show this, so no test guards it.

**Remove files**

- It deletes the content file, the thumbnail, the Pending update files, and the cached copies of a Supporter-only listing.
- Each failure is logged with the listing's ID and the file name. The next file is still tried.
- If the cached copies can't be listed, that is logged with the listing's ID.
- The shared file helpers hide some failures. The module needs deletes that report them. The shared helpers don't change for their other callers.

The callers keep permission checks, audit entries and response bodies.

### Report flags

- One rule: when a target goes, its open Reports are flagged in the same transaction, whoever removed it.
- The flag stays on the Report model. The two controller helpers that wrap it are deleted.
- A flag error is no longer swallowed. It fails the removal and rolls it back.
- A flag doesn't resolve a Report, notify anyone, or change the snapshot.

### Callers

Every caller runs Remove rows, writes its audit entry after the commit, then runs Remove files.

**Delete route**

- It checks permission as today, then removes the listing in that order.
- If this call did not remove the listing, it answers today's `404` and writes no audit entry.
- A failed file delete still answers success.

**Quarantine sweep**

- It still runs at boot, every hour, and before the catalog is read. It still never throws.
- Just before each removal it reads the listing again. It skips a listing that is gone, released, or has a later deadline. No `await` comes between that read and Remove rows.
- It counts and logs `quarantine_expired` only for a listing that this call removed. The entry describes the removed row and still names the author.

**Erasure**

- It calls Remove rows inside its own transaction.
- Its transaction takes the write lock at the start, as Remove rows does. An Erasure then waits while the Discord bot writes, and doesn't fail at once.
- It calls Remove rows before its own Pending update cleanup. Otherwise the module finds no Pending update files.
- With content removal, all the account's listings go through the module.
- With content kept, only the listings that are not approved go through it. The approved ones move to the Placeholder, as today.
- Pending updates and held mark picks on kept listings stay Erasure's own work.
- With content removal, it flags open Reports on the account's comments before it deletes them.
- It always flags open Reports on the account's profile.
- Its audit entry, its returned counts and its avatar and account-cache cleanup don't change.

**Comment delete route**

- It flags open Reports on the comment for every delete, in the same transaction as the row and the comment count.
- The comment model's delete moves to the shared transaction helper, because its hand-written one can't be nested. The flag is set inside it. It takes the write lock at the start, as Remove rows does.

**Account merge**

- It flags open Reports on the profile that goes away, in its own transaction. A dry run still changes nothing.

### Schema step

- A new step flags each open, unflagged Report whose listing, comment or profile does not exist.
- It uses the time of the run. The real time of the removal is not known.
- It finds the target by its own ID, so it also repairs a comment Report with no recorded parent.
- It reports a change only when it flagged a row. Like every step, it runs at each boot, so a second run changes nothing.
- No column and no table changes.

### Client

- The Reports tab shows "It was removed." in place of "Its author deleted it." It adds "Use the snapshot below to decide." only when the Report has a snapshot.
- The code comments that say the author removed the content, or that the account still exists, are corrected too.
- The server and client changes can ship in either order.

### Unchanged

- Response shapes, audit action names and the `target_gone` field.
- The order in which the delete route answers `404` and `403`.

## Testing Decisions

- A good test calls the module or a caller's entry, then checks what remains: rows, files on disk, Report flags, audit entries and the response. It doesn't check how the module does it.
- Two seams, both on the scratch database and scratch storage folders.

**Seam 1: the Listing removal module**, for every rule:

- One listing with content, thumbnail, Pending update files and cached copies: the row and every file go.
- Reports on the listing and its comments are flagged. A resolved Report, and a Report on another listing, are not.
- Several listings in one call.
- A listing that is already gone: not in the result, and nothing is logged as removed.
- A file delete that fails, once for each kind of file: the listing is gone, the other files are gone, and the log names the listing and the file.
- A row delete that fails: the row, every file and every Report flag are as before.
- Remove rows inside a caller's transaction that rolls back: nothing changed.

**Seam 2: the callers**, wiring only:

- Delete route: an author's delete and a staff takedown both flag Reports. A failed file delete answers success.
- Sweep: Reports are flagged. Two overlapping sweeps count one removal and write one `quarantine_expired` entry. A listing released after the sweep's first read stays. A thumbnail replaced after that read is deleted too.
- Delete route and sweep: the audit entry exists before the first file delete starts.
- Erasure with content removed: Reports on its listings, on their comments, on its comments elsewhere and on its profile are flagged.
- Erasure with content kept: the profile's Reports and those on its unapproved listings are flagged. Reports on kept listings and kept comments are not.
- Comment delete route: a staff delete flags Reports.
- Account merge: open Reports on the merged-away profile are flagged. A dry run flags none.
- Schema step: it flags a missing target of each of the three kinds. It leaves live targets, resolved Reports and flagged Reports alone. A second run reports no change.
- Client: the Reports tab test expects the neutral text, and still finds no **View** button. A flagged Report with no snapshot shows only the first sentence.

**Bug tests**

- The staff takedown, sweep, Erasure, staff comment delete and overlapping-sweep tests are written first, and must fail on main.

**Prior art**: the Reports suite (author delete), the Quarantine suite, the account-deletion suite, the Listing edit suite (rollback and failed files) and the boot-schema suite.

## Out of Scope

- Listing publish (candidate 2). It gets its own spec.
- The reason a target went. It needs a new column, and staff did not ask for it.
- A sweep for stray files on disk.
- Rejection or discard of a Pending update. The listing stays, so it is not a removal.
- Erasure's other tables, and the rest of account merge.
- The other review candidates, and the two small defects found beside them: the unclamped comment `limit`, and `voted` on a Feedback status change.

## Further Notes

- A staff takedown left the listing's own Report unflagged on purpose, because staff resolve it next. The user reversed that on 2026-12-21, so that every removal follows one rule.
- `listing_dependencies.source_id` is not a foreign key on purpose. A removed source stays named, and Dependency resolution answers `not_found`.
- An adversarial review and a mediation of this spec ran on 2026-12-21. Their edits are folded in.
- The internal server docs don't describe removal steps, so they need no edit for this effort.
