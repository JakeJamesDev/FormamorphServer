# 03: Report flags for comment deletes, merges and old Reports

Status: ready-for-agent
Blocked by: None (can start immediately)
Recommended model: Claude Opus 5.6 (`claude-opus-5-6`)
Reasoning effort: high
Model rationale: Named risk, a migration: the schema step writes to production Reports at the next boot, and a wrong match would mark live content as gone.

## What to build

Staff see a Report as gone when staff delete the comment, and when an account merge removes the profile. At the next boot, old open Reports whose target is already missing are flagged too.

See "Report flags", "Comment delete route", "Account merge" and "Schema step" in the spec. This ticket needs nothing from the Listing removal module. Ticket 01 deletes the controller helper that flags a listing's Reports, so leave that helper here.

## Acceptance criteria

- [ ] Every comment delete flags open Reports on the comment, whoever deletes it. The flag, the row and the listing's comment count change in one transaction, or not at all.
- [ ] The comment model's delete uses the shared transaction helper.
- [ ] An account merge flags open Reports on the merged-away profile in its own transaction. A dry run flags none.
- [ ] A new schema step flags each open, unflagged Report whose listing, comment or profile does not exist. It repairs a comment Report with no recorded parent.
- [ ] The step leaves live targets, resolved Reports and flagged Reports alone. A second run reports no change, and a new database reports no change.
- [ ] The controller helper that flags one target is deleted, with no reference left.
- [ ] The staff comment delete and merge tests were seen to fail before the change.
