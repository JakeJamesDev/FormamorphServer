# 02: Erasure through Listing removal

Status: ready-for-human
Blocked by: 01
Recommended model: Claude Sonnet 5.6 (`claude-sonnet-5-6`)
Reasoning effort: medium
Model rationale: No named risk: Erasure already runs in one synchronous transaction, the module comes from ticket 01, and the account-deletion and pending-update suites check the result.

## What to build

Erasure removes listings through the **Listing removal** module. Staff then see every open Report on what the Erasure deleted as gone, on the profile too. Reports on kept work stay live.

See "Erasure" under Callers in the spec.

## Acceptance criteria

- [x] Erasure calls Remove rows inside its own transaction, before its own Pending update cleanup. It calls Remove files after its audit entry. (Code order; "writes its entry before the first file delete".)
- [x] Erasure's transaction takes the write lock at the start, as Remove rows does, so that it waits for the Discord bot's write. The in-memory test database can't show this: check it with two connections to one scratch file, and record the result under "Landed". (Recorded below.)
- [x] With content removed, all the account's listings go through the module. With content kept, only the listings that are not approved do. (The two Erasure flag tests.)
- [x] With content removed, open Reports are flagged on the account's listings, on the comments under them, on the account's comments on other listings, and on its profile. ("flags the Reports on everything it deletes when the content goes".)
- [x] With content kept, open Reports are flagged on the profile and on the removed unapproved listings with their comments. Reports on kept listings and kept comments don't change. ("flags the Reports on the profile and the unapproved listings only".)
- [x] An Erasure that fails part way leaves the rows, the files and the Report flags as they were. ("leaves rows, files and Reports as they were when it fails part way".)
- [x] The audit entry, the returned counts, and the avatar and account-cache cleanup are unchanged. The existing account-deletion and pending-update suites pass with no edits to their assertions. (Full `npm test`; neither file changed.)
- [x] No listing row is deleted outside the module. (Search: the one `DELETE FROM worlds` in `src` is in `ListingRemoval.js`.)
- [x] The Report flag tests were seen to fail before the change. (Both flag tests found no flagged Report.)

## Landed

**Write-lock check.** A second process held the write lock for 1500 ms on a scratch database file, and Erasure started in that time. With the immediate transaction, Erasure waited 1556 ms and succeeded. With a deferred transaction, it failed after 1 ms with `SQLITE_BUSY`. No test in the suite guards this.

**Not verified:** nothing.

**For you:** nothing.
