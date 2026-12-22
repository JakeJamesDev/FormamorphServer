# 03: The Podium follows the account

Status: ready-for-agent
Blocked by: 02
Recommended model: Claude Opus 5.6 (`claude-opus-5-6`)
Reasoning effort: high
Model rationale: Named risk, migration: a schema step links live Places to accounts, and a wrong link or a gap after a rollback leaves an erased name on the public Podium.

## What to build

Each Place on a Podium knows its author's account. A renamed winner shows under the new name. An erased winner is gone, also after a rename. A name that changes hands never touches another winner's Place.

See "Podium" and the parts of "Schema step" about Places in the spec. Ticket 04 adds the results Notice, and its fill in the same schema step.

## Acceptance criteria

- [ ] Announce and the Podium edit store the author's account ID with each Place. The public reply doesn't include it.
- [ ] Rename, merge and Erasure find Places by that ID only. The list has the new column.
- [ ] A winner is renamed: the Podium shows the new name.
- [ ] A winner is renamed and then erased: neither name is on the Podium. This holds with content kept and with content deleted, and the Listing's name stays.
- [ ] Another account takes a winner's old name and is erased: the winner's name stays on the Podium.
- [ ] A merge puts the kept account's name on the Place. When both accounts placed in one Decided Contest, both Places stay. The merge report counts the changed Places, and the dry run gives the same count.
- [ ] An Erasure points the Place at the Placeholder. A Podium edit afterwards still works.
- [ ] The schema step links a Place from its Listing's author. In the boot that adds the column, a Place with no Listing takes the account with exactly the stored name. A Place that matches nobody stays empty.
- [ ] A Place written without an ID after the step gets it from its Listing at the next boot. A Place with no Listing stays empty then, also when a new account has the stored name.
- [ ] A database from before the Podium gets the ID for its old winner. A fresh database and the oldest one end with the same schema.
- [ ] The step logs how many Places it linked and how many it couldn't. A boot that finds nothing to fill changes and logs nothing.
- [ ] Tests that store a Podium directly or insert a Place by hand pass the author's ID. Their expected results don't change.
- [ ] The tests for the first two rows of the spec's Problem Statement table fail on main.
- [ ] The **Account references** section of the internal server docs covers the Podium, the schema step, and what the older release's merge tool does after a rollback.

For you: deploy this ticket together with ticket 04. The match by name for sent Notices runs only in the boot that adds the column.
