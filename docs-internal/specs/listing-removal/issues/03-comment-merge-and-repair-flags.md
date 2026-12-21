# 03: Report flags for comment deletes, merges and old Reports

Status: ready-for-human
Blocked by: None (can start immediately)
Recommended model: Claude Opus 5.6 (`claude-opus-5-6`)
Reasoning effort: high
Model rationale: Named risk, a migration: the schema step writes to production Reports at the next boot, and a wrong match would mark live content as gone.

## What to build

Staff see a Report as gone when staff delete the comment, and when an account merge removes the profile. At the next boot, old open Reports whose target is already missing are flagged too.

See "Report flags", "Comment delete route", "Account merge" and "Schema step" in the spec. This ticket needs nothing from the Listing removal module. Ticket 01 deletes the controller helper that flags a listing's Reports, so leave that helper here.

## Acceptance criteria

- [x] Every comment delete flags open Reports on the comment, whoever deletes it. The flag, the row and the listing's comment count change in one transaction, or not at all. (`reports.test.js`: "a deleted comment" (3 tests), plus the author-delete test that was there)
- [x] The comment model's delete uses the shared transaction helper. (`reports.test.js`: the delete now nests in a caller's transaction and rolls back with it)
- [x] An account merge flags open Reports on the merged-away profile in its own transaction. A dry run flags none. (`mergeUsers.test.js`: the flag, the dry run, and a failed flag that rolls the merge back)
- [x] A new schema step flags each open, unflagged Report whose listing, comment or profile does not exist. It repairs a comment Report with no recorded parent. (`bootSchema.test.js`: "flags each open report whose target is gone, and no other, once")
- [x] The step leaves live targets, resolved Reports and flagged Reports alone. A second run reports no change, and a new database reports no change. (the same test, and the fresh-database step list)
- [x] The controller helper that flags one target is deleted, with no reference left. (a search of `src`, `tests` and `docs-internal/server.md` finds none)
- [x] The staff comment delete and merge tests were seen to fail before the change. (both failed on `f56ab78` with `target_gone_at` null)

## Landed

Each guard was broken on purpose, 14 ways, and a test caught each one.

**Not verified**

- The schema step has not run on a copy of the production database. It ran on the oldest schema in the boot-schema suite.

**For you**

- After the deploy, the boot log shows `Schema: applied reportTargetsGone` if any old open Report had a missing target. Those Reports then show as gone in the Reports queue.
