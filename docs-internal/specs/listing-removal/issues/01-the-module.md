# 01: The Listing removal module

Status: ready-for-human
Blocked by: None (can start immediately)
Recommended model: Claude Opus 5.6 (`claude-opus-5-6`)
Reasoning effort: high
Model rationale: Named risk, concurrency: sweeps overlap each other, staff releases and author edits, and a wrong order deletes a listing for good or loses its audit entry.

## What to build

The **Listing removal** module, with the delete route and the Quarantine sweep on it. When a listing goes by either path, its row goes and its open Reports are flagged in one transaction. Then the caller writes its audit entry. Then the files go.

See "The module", "Report flags", "Delete route" and "Quarantine sweep" in the spec. Erasure moves in ticket 02. Ticket 03 deletes the controller helper that flags one target, so leave that helper here.

## Acceptance criteria

- [x] The module has Remove rows and Remove files, as the spec describes them, and no call that runs both. (`src/models/ListingRemoval.js` exports `removeRows` and `removeFiles`)
- [x] Remove rows works in its own transaction and inside a caller's. An error, or a rollback by the caller, leaves the rows, the files and the Report flags as they were. (tests "changes nothing when a row delete / Report flag fails part way" and "… when the caller's transaction rolls back")
- [x] File names and the Supporter-only flag come from the deleted row. A listing that was already gone is not in the result. (tests "deletes a thumbnail that was replaced after its first read" and "… leaves out one that was already gone"; the row comes from `DELETE … RETURNING *`)
- [x] Remove files tries every file and never throws. For each kind of file, a failure is logged with the listing's ID and the file name. A failure to list the cached copies is logged with the listing's ID. (tests "logs a <kind> that cannot be deleted …", once per kind, and "logs the listing when its cached copies cannot be listed …")
- [x] The shared file helpers behave as before for every other caller. (read in review: only `deleteSupporterFilesWithPrefix` changed, to use the shared listing of names; the full suite passes)
- [x] An author's delete and a staff takedown both flag open Reports on the listing and on its comments. Resolved Reports and Reports on other listings don't change. (tests "flags the Reports on …" and "flags open Reports on the listing and its comments, and no others")
- [x] The delete route answers success when a file can't be deleted. It answers `404`, with no audit entry, when another call removed the listing first. (three route tests: a blocked file, two deletes at once, and a row taken after the permission check)
- [x] Two overlapping sweeps count one removal and write one `quarantine_expired` entry, which names the author. (test "counts and logs one removal when two sweeps overlap")
- [x] The sweep leaves a listing that staff released after its first read. It deletes a thumbnail that was replaced after that read. (tests "leaves a listing that was released …" and "deletes a thumbnail that was replaced …")
- [x] In both callers, the audit entry exists before the first file delete starts. (test "writes its entry before the first file delete", in both callers)
- [x] The controller helper that flags a listing's Reports is deleted, with no reference left. (`flagDeletedListing`, checked with grep)
- [x] The tests for the staff takedown, the sweep's flags and the overlapping sweeps were seen to fail before the change. (run on the old callers: `[false, false]` for both flag tests, and a count of 2 for the sweeps)

## Landed

**Not verified**

- No automated test covers the wait for the Discord bot's write lock, because the suite's database is in memory. A probe with two connections to one file showed it: a deferred transaction failed after 0 ms, and the immediate one that Remove rows uses waited the full 5 s timeout.

**For you**

- Nothing. The next staff takedown of a reported listing shows its Report as gone in the Reports tab.
