# 03: The Podium follows the account

Status: ready-for-human
Blocked by: 02
Recommended model: Claude Opus 5.6 (`claude-opus-5-6`)
Reasoning effort: high
Model rationale: Named risk, migration: a schema step links live Places to accounts, and a wrong link or a gap after a rollback leaves an erased name on the public Podium.

## What to build

Each Place on a Podium knows its author's account. A renamed winner shows under the new name. An erased winner is gone, also after a rename. A name that changes hands never touches another winner's Place.

See "Podium" and the parts of "Schema step" about Places in the spec. Ticket 04 adds the results Notice, and its fill in the same schema step.

## Acceptance criteria

- [x] Announce and the Podium edit store the author's account ID with each Place. The public reply doesn't include it. (`podiumAccounts.test.js` "is stored by an announce and by an edit, and is in no reply"; the announce reply is checked whole in `contestEntries.test.js`)
- [x] Rename, merge and Erasure find Places by that ID only. The list has the new column. (tests "another account with the name that a Place still holds", one for each operation; the list test)
- [x] A winner is renamed: the Podium shows the new name. (test "shows under the new name")
- [x] A winner is renamed and then erased: neither name is on the Podium. This holds with content kept and with content deleted, and the Listing's name stays. (test "leaves neither name after an Erasure", both cases through the route and the sweep)
- [x] Another account takes a winner's old name and is erased: the winner's name stays on the Podium. (test "keeps the Place when another account takes the old name and is erased")
- [x] A merge puts the kept account's name on the Place. When both accounts placed in one Decided Contest, both Places stay. The merge report counts the changed Places, and the dry run gives the same count. (test "keep both Places under the kept account, and the dry run counts the same")
- [x] An Erasure points the Place at the Placeholder. A Podium edit afterwards still works. (test "works, and keeps the Place with the Placeholder")
- [x] The schema step links a Place from its Listing's author. In the boot that adds the column, a Place with no Listing takes the account with exactly the stored name. A Place that matches nobody stays empty. (`placementAuthors.test.js` "links by the Listing first, then by the exact name, and logs both counts")
- [x] A Place written without an ID after the step gets it from its Listing at the next boot. A Place with no Listing stays empty then, also when a new account has the stored name. (test "links a Place that an older release wrote, by its Listing only")
- [x] A database from before the Podium gets the ID for its old winner. A fresh database and the oldest one end with the same schema. (`bootSchema.test.js` "links the winner of a database from before the podium to its account", and the shape test)
- [x] The step logs how many Places it linked and how many it couldn't. A boot that finds nothing to fill changes and logs nothing. (the log lines are asserted in `placementAuthors.test.js`)
- [x] Tests that store a Podium directly or insert a Place by hand pass the author's ID. Their expected results don't change. (merge, deletion, contest entries, events and shared-place suites)
- [x] The tests for the first two rows of the spec's Problem Statement table fail on main. (both ran against `3faf21d` and failed on the name that the Podium shows)
- [x] The **Account references** section of the internal server docs covers the Podium, the schema step, and what the older release's merge tool does after a rollback. (`docs-internal/server.md`; the rollback query ran against a scratch database)

For you: deploy this ticket together with ticket 04. The match by name for sent Notices runs only in the boot that adds the column.

## Landed

Two rulings of the spec session changed the plan. A Place that the step links to the Placeholder also gets the name
"[deleted user]". Only the step adds the column, so `tables.js` doesn't have it. The review found the rollback part of
the server docs wrong for a live account, fixed before the landing. The GLOSSARY entry for **Podium** now says that the
author's name follows the account.

**Not verified**

- The step on a copy of the production database. Its tests build the Podium table as it was before the step.

**For you**

- Deploy this ticket together with ticket 04. The match by name for sent Notices runs only in the boot that adds the column.
