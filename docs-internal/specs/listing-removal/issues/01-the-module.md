# 01: The Listing removal module

Status: ready-for-agent
Blocked by: None (can start immediately)
Recommended model: Claude Opus 5.6 (`claude-opus-5-6`)
Reasoning effort: high
Model rationale: Named risk, concurrency: sweeps overlap each other, staff releases and author edits, and a wrong order deletes a listing for good or loses its audit entry.

## What to build

The **Listing removal** module, with the delete route and the Quarantine sweep on it. When a listing goes by either path, its row goes and its open Reports are flagged in one transaction. Then the caller writes its audit entry. Then the files go.

See "The module", "Report flags", "Delete route" and "Quarantine sweep" in the spec. Erasure moves in ticket 02. Ticket 03 deletes the controller helper that flags one target, so leave that helper here.

## Acceptance criteria

- [ ] The module has Remove rows and Remove files, as the spec describes them, and no call that runs both.
- [ ] Remove rows works in its own transaction and inside a caller's. An error, or a rollback by the caller, leaves the rows, the files and the Report flags as they were.
- [ ] File names and the Supporter-only flag come from the deleted row. A listing that was already gone is not in the result.
- [ ] Remove files tries every file and never throws. For each kind of file, a failure is logged with the listing's ID and the file name. A failure to list the cached copies is logged with the listing's ID.
- [ ] The shared file helpers behave as before for every other caller.
- [ ] An author's delete and a staff takedown both flag open Reports on the listing and on its comments. Resolved Reports and Reports on other listings don't change.
- [ ] The delete route answers success when a file can't be deleted. It answers `404`, with no audit entry, when another call removed the listing first.
- [ ] Two overlapping sweeps count one removal and write one `quarantine_expired` entry, which names the author.
- [ ] The sweep leaves a listing that staff released after its first read. It deletes a thumbnail that was replaced after that read.
- [ ] In both callers, the audit entry exists before the first file delete starts.
- [ ] The controller helper that flags a listing's Reports is deleted, with no reference left.
- [ ] The tests for the staff takedown, the sweep's flags and the overlapping sweeps were seen to fail before the change.
