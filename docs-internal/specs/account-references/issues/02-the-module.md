# 02: The Account references module

Status: ready-for-agent
Blocked by: 01
Recommended model: Claude Opus 5.6 (`claude-opus-5-6`)
Reasoning effort: high
Model rationale: Named risk, concurrency: the merge tool is a second process that reads both accounts before it locks, and this ticket moves the row changes of a merge and an Erasure, which nobody can undo.

## What to build

One module holds the list of account references. Rename, merge and Erasure all change their rows through it. A test fails when a new column holds an account and has no rule. Two merge faults go away: a mod can no longer close a Report about a staff account's Listing after a merge, and a merge can't leave one account with two Entries in a Contest that isn't Decided.

See "The module", "Transactions", "Reports", "Two Entries" and "Unknown references" in the spec. The Podium still follows the name here, and Notices don't change yet. Tickets 03, 04 and 05 add those rules.

## Acceptance criteria

- [ ] The module offers a rename, a merge and an Erasure of an account's references. The rename route, the merge tool and the Erasure use it. No other list of account columns is left in the source.
- [ ] Every foreign key to an account, and every other column that holds an account ID or a username, has an entry with a rule for each operation. The list also names the columns that the spec lists because a search by column name can't find them.
- [ ] The list test compares the entries with the live schema: no reference without an entry, no entry without a column, and the delete rule of each foreign key that a rule relies on. A temporary table with an unnamed account column turns it red.
- [ ] Each operation is one immediate transaction and reads its accounts again inside it. When the kept account is renamed after the merge tool looked it up, the merge uses the new name.
- [ ] A merge moves the reported author's ID on open and resolved Reports. After a merge into a staff account, a mod gets `403` for the open Report. The stored username stays as filed.
- [ ] When both accounts have an Entry in a Contest that isn't Decided, the dry run and the real run both refuse. The error names the Contest and both Listings, and nothing changes. This holds for a running Contest and for Judging, and for an Entry that is quarantined or waiting for review.
- [ ] After one of the two Entries is withdrawn, the merge works.
- [ ] Two accounts with an Entry in the same Decided Contest merge, and both Entries stay.
- [ ] A merge still refuses a foreign key that the list doesn't name. A rename and an Erasure don't check for one.
- [ ] A taken name and a cleared flag give today's answers to a rename. A rename that fails changes nothing.
- [ ] The merge, account deletion and rename suites keep their expected results.
- [ ] The tests for the merge rows of the spec's Problem Statement table fail on main.
- [ ] The internal server docs have an **Account references** section beside **Event transitions**. It says to add a rule with each new account column.
