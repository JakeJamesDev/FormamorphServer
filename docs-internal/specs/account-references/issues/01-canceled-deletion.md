# 01: Canceled deletion

Status: ready-for-human
Blocked by: None (can start immediately)
Recommended model: Claude Sonnet 5.6 (`claude-sonnet-5-6`)
Reasoning effort: medium
Model rationale: No named risk: the check is one read inside a transaction that is already synchronous, the spec settles the rule, and the review reproduced the fault.

## What to build

A player signs in while the Erasure sweep works on another account. The app tells them that their deletion is canceled, and their account stays.

See the last lines of the Problem Statement and "Transactions" in the spec, for the sweep's rule only. The module comes in ticket 02.

## Acceptance criteria

- [x] An Erasure that the sweep starts reads the account again inside its transaction. It stops if the deletion request that made it due no longer stands. (`eraseRows` compares the stamp; both sweep tests)
- [x] Two accounts are due. While the sweep deletes the first one's files, the second one's owner signs in through the route. The answer says that the deletion is canceled. After the sweep, the account, its Listings and its comments are still there. (test "keeps the account whose owner signs in and is told so")
- [x] The same holds when the owner cancels and asks for a deletion again. The new request gets its full Grace Period, and a later sweep erases the account. (test "gives a request made again after that its full Grace Period"; it fails when only a missing stamp is checked)
- [x] The sweep doesn't count a skipped account and doesn't log a failure. No Audit log line says that the account was deleted. (count, `console.error` spy and Audit log read in both tests)
- [x] A due account that nobody canceled is erased as today, with its own choice to keep or delete content. (existing keep and delete tests in `accountDeletion.test.js`)
- [x] An Erasure from the command line works as today, for an account with no deletion request. (existing `deleteUser` tests)
- [x] The test for the canceled deletion fails on main. (both failed before the fix, 2 erased instead of 1)

## Landed

**Not verified**

- The new `not found` answer in `deleteUser.js` has no test. Only a second process that erases the same account can reach it.

**For you**

- Nothing. The change has no UI.
