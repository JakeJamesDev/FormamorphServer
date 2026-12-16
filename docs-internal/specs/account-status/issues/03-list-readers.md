# 03: List readers use the condition

Status: ready-for-agent
Blocked by: 01
Recommended model: Claude Sonnet 5.5 (`claude-sonnet-5-5`)
Reasoning effort: medium
Model rationale: No named risk: two queries take the condition ticket 01 built, with a known reproduction for each.

## What to build

A supporter whose Suspension ended shows on the Supporter wall at once. Staff see an ended Suspension as Normal in the linked-accounts list at once. Neither query writes.

See "Callers" and "The three bug tests" in the spec.

## Acceptance criteria

- [ ] The bug tests are written first and fail on main. They use a suspended row with a past end, written straight to the database, with no sweep and no sign-in.
- [ ] The Supporter wall uses the Not-suspended-now condition and binds the current instant.
- [ ] The staff linked-accounts list reports an ended Suspension as Normal, through the condition.
- [ ] Each has a matching test that a Suspension before its end still hides the flair or shows Suspended.
- [ ] Neither route writes a `suspension_expired` entry.
