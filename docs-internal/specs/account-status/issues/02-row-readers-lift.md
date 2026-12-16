# 02: Row readers lift on read

Status: ready-for-agent
Blocked by: 01
Recommended model: Claude Sonnet 5.5 (`claude-sonnet-5-5`)
Reasoning effort: medium
Model rationale: No named risk: two live bugs with a known reproduction, each fixed by calling the read ticket 01 built. The spec settles the like's refusal text and code.

## What to build

A player whose Suspension ended, before the sweep ran, can link a Patreon membership and can like a listing from an Install their account claimed. Before the end, both stay refused as today.

See "Callers" and "The three bug tests" in the spec.

## Acceptance criteria

- [ ] The bug tests are written first and fail on main. They use a suspended row with a past end, written straight to the database, with no sweep and no sign-in.
- [ ] The Patreon link callback reads the account through Read one account and asks Is suspended.
- [ ] The claimed-Install lookup returns the columns the read needs. The Anonymous Like reads through the module and asks Is suspended.
- [ ] The like keeps its own refusal text and `ACCOUNT_SUSPENDED` code. A removal of an Anonymous Like still works while suspended.
- [ ] Each fix has a matching test that a Suspension before its end still refuses.
- [ ] The callback and the like each leave exactly one `suspension_expired` entry with no actor.
