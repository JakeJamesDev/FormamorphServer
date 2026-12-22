# 01: Canceled deletion

Status: ready-for-agent
Blocked by: None (can start immediately)
Recommended model: Claude Sonnet 5.6 (`claude-sonnet-5-6`)
Reasoning effort: medium
Model rationale: No named risk: the check is one read inside a transaction that is already synchronous, the spec settles the rule, and the review reproduced the fault.

## What to build

A player signs in while the Erasure sweep works on another account. The app tells them that their deletion is canceled, and their account stays.

See the last lines of the Problem Statement and "Transactions" in the spec, for the sweep's rule only. The module comes in ticket 02.

## Acceptance criteria

- [ ] An Erasure that the sweep starts reads the account again inside its transaction. It stops if the deletion request that made it due no longer stands.
- [ ] Two accounts are due. While the sweep deletes the first one's files, the second one's owner signs in through the route. The answer says that the deletion is canceled. After the sweep, the account, its Listings and its comments are still there.
- [ ] The same holds when the owner cancels and asks for a deletion again. The new request gets its full Grace Period, and a later sweep erases the account.
- [ ] The sweep doesn't count a skipped account and doesn't log a failure. No Audit log line says that the account was deleted.
- [ ] A due account that nobody canceled is erased as today, with its own choice to keep or delete content.
- [ ] An Erasure from the command line works as today, for an account with no deletion request.
- [ ] The test for the canceled deletion fails on main.
