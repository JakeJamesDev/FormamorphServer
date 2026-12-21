# 02: Erasure through Listing removal

Status: ready-for-agent
Blocked by: 01
Recommended model: Claude Sonnet 5.6 (`claude-sonnet-5-6`)
Reasoning effort: medium
Model rationale: No named risk: Erasure already runs in one synchronous transaction, the module comes from ticket 01, and the account-deletion and pending-update suites check the result.

## What to build

Erasure removes listings through the **Listing removal** module. Staff then see every open Report on what the Erasure deleted as gone, on the profile too. Reports on kept work stay live.

See "Erasure" under Callers in the spec.

## Acceptance criteria

- [ ] Erasure calls Remove rows inside its own transaction, before its own Pending update cleanup. It calls Remove files after its audit entry.
- [ ] With content removed, all the account's listings go through the module. With content kept, only the listings that are not approved do.
- [ ] With content removed, open Reports are flagged on the account's listings, on the comments under them, on the account's comments on other listings, and on its profile.
- [ ] With content kept, open Reports are flagged on the profile and on the removed unapproved listings with their comments. Reports on kept listings and kept comments don't change.
- [ ] An Erasure that fails part way leaves the rows, the files and the Report flags as they were.
- [ ] The audit entry, the returned counts, and the avatar and account-cache cleanup are unchanged. The existing account-deletion and pending-update suites pass with no edits to their assertions.
- [ ] No listing row is deleted outside the module.
- [ ] The Report flag tests were seen to fail before the change.
