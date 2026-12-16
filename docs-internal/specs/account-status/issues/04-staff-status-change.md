# 04: The staff status change in the module

Status: ready-for-agent
Blocked by: 01
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: high
Model rationale: Named risk, concurrency: status and role now write in one transaction, and session revoke and the lift order must hold across it.

## What to build

The staff status route makes its status change through the module. Staff see the same answers, in the same order, and the same audit entries. A status and a role in one request both apply or both fail.

See "Check a status change", "Change status" and "The staff status route" in the spec.

## Acceptance criteria

- [ ] Check a status change names its three errors and changes nothing. A length with no status is the second error.
- [ ] The controller calls it after the reserved account guard and before the permission ladder, and maps each error to today's code and text.
- [ ] Change status lifts the target first, sets or clears the end, revokes sessions only on a new Suspension, and writes `user_suspended` or `user_unsuspended`. Normal to Flagged and back writes no entry.
- [ ] Status and role in one body write in one transaction. `user_suspended` comes before `role_changed`.
- [ ] Module tests cover each named error, each status change and its entry, no entry for an unchanged status and end, revoke on a new Suspension only, and the lift logged first with no actor on an ended target.
- [ ] HTTP tests: a bad length on a target the actor cannot moderate answers 400; a length with no status answers 400; status and role in one body both apply with sessions revoked.
- [ ] Rule cases in the timed-suspension suite move down to the module once the module tests cover them. Wiring cases stay.
