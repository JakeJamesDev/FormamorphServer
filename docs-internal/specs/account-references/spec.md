# Spec: Account References

Status: ready-for-agent
Spec session: account-references — spec

Uses the GLOSSARY.md words **Account reference**, **Erasure**, **Placeholder**, **Podium**, **Place**, **Entry**, **Contest**, **Judging**, **Decided** and **Notice**. Comes from the 2026-12-21 architecture review, candidate 2. The work is on the server only.

## Problem Statement

An account can be renamed, merged into another account, or erased. Each operation keeps its own idea of the places where the account appears, and those ideas disagree. A Podium is matched by the text of a name, not by account.

| What happens | Result today |
|---|---|
| An account places, is renamed, then is erased | Its old name stays on the public Podium. |
| Another account takes that old name and is erased | The first account's Podium name becomes "[deleted user]". |
| An account is merged into a staff account while a Report on its Listing is open | A mod can close that Report. Without the merge, the mod gets `403`. |
| Two accounts with an Entry in the same Contest are merged | One account has two Entries in one Contest. |

Scratch tests on 2026-12-21 showed all four.

From reading the code: the results Notice in every inbox also names the Podium's authors. No operation changes it, so an erased account's name stays there. The Privacy Policy says that the name is gone.

## Solution

One **Account references** module names every place an account appears, and what a rename, a merge and an Erasure each do there.

| Place | Rename | Merge | Erasure |
|---|---|---|---|
| Podium | New name | Kept account's name | "[deleted user]" |
| Sent results Notice | Same as the Podium | Same as the Podium | Same as the Podium |
| Report: stored username | As filed | As filed | As filed |
| Report: author's account ID | No change | Moves to the kept account | No change |
| Two Entries, Contest not Decided | n/a | Refused | n/a |
| Two Entries, Contest Decided | n/a | Both stay | n/a |

Each Place on a Podium stores its author's account ID, so a name that changes hands never matters again.

## User Stories

1. As a player who deletes their account, I want my name gone from every Podium, so that the Privacy Policy is true.
2. As a player who was renamed and then deletes their account, I want my name gone too, so that an old name doesn't outlive me.
3. As a player who deletes their account, I want my name gone from the results Notices in other inboxes, so that nobody can still read it there.
4. As a player who deletes their account and keeps their Listings, I want the Podium to keep the Listing's name, as today, so that the archive still reads.
5. As a player who deletes their account and their Listings, I want the same result on the Podium, as today, so that both choices protect me.
6. As a contest winner, I want my Place to stay mine when someone else takes my old name, so that their Erasure doesn't remove my name.
7. As a contest winner who was renamed, I want my new name on past Podiums, so that players can find me.
8. As a contest winner who was renamed, I want the results Notice to show my new name, so that it matches the Podium.
9. As a player with two accounts, I want my Places under the kept name after a merge, as today, so that my history is in one place.
10. As a player with two accounts, I want both Places kept when both accounts placed in a finished Contest, so that a merge takes nothing away.
11. As a contest entrant, I want one Entry per person, also after a merge, so that the Contest is fair.
12. As a player, I want a changed name in an old Notice to stay quiet, so that the Notice doesn't become unread or come back after I dismissed it.
13. As a player, I want the results Notice to stay in my language, so that a name change doesn't turn it into English.
14. As a player with a released app, I want the same reply shapes, so that the app works without an update.
15. As staff, I want a rule-breaking name gone from Podiums and Notices after the rename, so that the rename does its job everywhere.
16. As staff, I want a Report to keep the username as filed, so that I can see who was reported.
17. As a mod, I want to be refused on a Report about a staff account's Listing, also after a merge, so that staff don't moderate each other.
18. As an admin, I want my edited text of a results Notice kept, with only the name changed, so that my wording survives.
19. As an admin, I want the Podium edit to work as today, so that corrections don't change.
20. As the operator, I want a merge refused when both accounts have an Entry in a Contest that isn't Decided, so that I can choose which one leaves.
21. As the operator, I want that refusal to name the Contest and both Listings, so that I know what to withdraw.
22. As the operator, I want the dry run to give the same refusal, so that I learn it before I apply the merge.
23. As the operator, I want the merge report to count changed Places and changed Notices, so that I can check the result.
24. As the operator, I want a log line for a Notice that still holds an old name, so that I can edit it by hand.
25. As the operator, I want that log line to leave the old name out, so that the log doesn't keep what an Erasure removed.
26. As the operator, I want a failed rename, merge or Erasure to change nothing, so that I can run it again.
27. As the operator, I want existing Podiums linked to their accounts at the first boot, so that past winners get the same protection.
28. As a player, I want the Privacy Policy to say that Reports keep a username, so that the policy is complete.
29. As a maintainer, I want one list of account references, so that a new operation doesn't start its own.
30. As a maintainer, I want a test to fail when a new column holds an account and has no rule, so that I decide before it ships.
31. As a maintainer, I want a merge to refuse an unknown reference, as today, so that nothing is lost on a database that is ahead of the list.

## Implementation Decisions

### The module

- It offers three things to its callers: rename an account, merge one account into another, and erase an account's references. Each changes rows only.
- It holds one list. Every column that holds an account ID or a copy of a username has an entry, with a rule for each operation. This list replaces the merge tool's rule table and its separate list of columns without a foreign key.
- A rule can hand the work to the model that owns the table, as Erasure does today for Formamorph AI usage, translation corrections, accepted coref contributions and the Patreon link. Those rules don't change.
- The list also names account columns that no operation changes, such as the Audit log, with that as their rule.
- Files, caches and Audit log lines stay with the callers. So do the Listing removal and the choice to keep content, which are about Listings.
- The checks on who may rename, merge or be erased stay with the callers.

### Transactions

- Each operation is one immediate transaction, so it waits while the Discord bot writes. Rename and merge don't do this today.
- The name change, the Podiums and the Notices save together, or nothing is saved.
- A taken name still gets today's rename refusal, and an account whose flag is already clear still gets today's `403`.

### Podium

- A Place gets a new column for its author's account ID: a nullable foreign key to the account that becomes empty if the account goes.
- Announce and the Podium edit store it from the Listing's author, beside the name.
- Rename, merge and Erasure find Places by this ID only. No operation matches a Podium by name.
- Erasure points the Place at the Placeholder and stores its name, whether the Listings stay or go. This matches what a kept Listing shows.
- The public reply doesn't include the account ID.

### Results Notice

- A new results Notice stores each author's account ID with the other values. It is found by that ID, so it is also found when a later Podium edit took the account's Place away.
- The operation changes the name in the stored values and in the stored English text. Every reader's language then shows the new name.
- Erasure also takes the account ID out of the stored values.
- A Notice that staff edited is plain text, and so are the two on production. For these, the operation looks at each Contest where the account has a Place. It replaces the exact phrase that the Notice was written with: the Listing's name, "by", and the author's name.
- The phrase must end where the name ends. "Marsh Light by wren" never matches "Marsh Light by wrenly". Usernames can have spaces, so it also never matches the start of a longer name on the same Podium.
- If the old name is still in that text afterwards, the server logs the Notice's ID and the Event's ID. The line doesn't hold the name.
- The change doesn't mark the Notice as edited, and doesn't touch who read or dismissed it. It isn't sent again.
- Recalled Notices change too.

### Reports

- A merge moves the reported author's ID to the kept account. This covers open and resolved Reports.
- The stored username stays as filed in all three operations.
- A Report on the profile that goes away is flagged as gone, as today.

### Two Entries

- Before it changes anything, a merge looks for a Contest that isn't Decided and has an Entry from both accounts. An Entry that is quarantined or waiting for review counts, as it does when a player publishes.
- If there is one, the merge stops with an error that names the Contest and both Listings. The dry run stops the same way.
- The operator then has one Entry withdrawn, by its author or by staff, and runs the merge again. The withdraw route allows this during Judging.
- In a Decided Contest, both Entries and both Places stay.

### Unknown references

- A merge still refuses to run when the live database has a foreign key to an account that the list doesn't name.
- Rename and Erasure don't stop for one. An Erasure has a promised date, and the foreign key's own delete rule still applies.
- The test in **Testing Decisions** is the guard for all three.

### Schema step

- One step adds the column and fills it for existing Places. It takes the author of the Place's Listing. If the Listing is gone, it takes the account with exactly the stored name. If there is none, the ID stays empty.
- The same step adds account IDs to results Notices that already store values, by matching their entries with the Contest's Podium. Production has none today, but the live Contest can be announced before this ships.
- The step logs how many Places it linked and how many it couldn't.
- It is additive, so a rollback needs no restore.

### Privacy Policy

- The part about moderation records after a deletion gets one sentence: a Report about your account or your work keeps the username it was filed with, and only staff can read it.

### Unchanged

- What Erasure does with Listings, comments, Likes, follows, Signals, and every other row it handles today.
- What a merge moves, drops or refuses today, apart from the rows named in this spec.
- The Audit log, in all three operations.
- The Podium checks, the announce rules and the wording of Notices.

### Docs

- The internal server docs get a short **Account references** section beside **Event transitions**. It tells a maintainer to add a rule with each new account column.

## Testing Decisions

- A good test starts a real operation, then reads what players and staff see: the Podium, the inbox, the Report queue. It doesn't check how the module does it.
- To fail a write, a test puts a temporary database trigger on it, as the merge suite does.
- The entry points all exist: the rename route, the deletion sweep, and the merge tool.

**Rename**

- A winner is renamed: the Podium and the inbox Notice show the new name, in English and in another language.
- A read Notice stays read and a dismissed one stays dismissed.
- A failing Notice write: the account keeps its old name and its flag, and the Podium doesn't change.
- A taken name and a cleared flag give today's answers.

**Erasure**

- A winner is renamed and then erased: neither name is on the Podium or in any inbox. It runs with content kept and with content deleted.
- Another account takes the winner's old name and is erased: the winner's name stays on the Podium and in the Notice.
- A winner loses the Place in a Podium edit and is then erased: the Notice doesn't hold the name.
- A failing Notice write: the account and its content are all still there, and the next sweep erases it.
- A Report on the erased account's Listing still shows the username as filed.

**Merge**

- Merge into a staff account with an open Report on the old account's Listing: a mod gets `403`.
- Both accounts have an Entry in a running Contest, and the same in Judging: the dry run and the real run both refuse, name both Listings, and change nothing. After one Entry is withdrawn, the merge works.
- Both accounts placed in one Decided Contest: both Places stay, under the kept name.
- The merge report counts the changed Places and Notices, and the dry run gives the same counts.

**Plain-text Notices**

- A Notice edited by staff keeps its other text, and the name in the phrase changes.
- A reworded phrase stays, and one log line names the Notice and the Event, without the username.
- A name that starts another name on the same Podium changes only its own phrase. One case uses a name with a space.

**The list**

- Every foreign key to an account in the live schema has an entry. So does every other column whose name suggests an account, unless a short list of exceptions names it, such as Discord user IDs.
- Every entry names a column that exists.
- For a rule that relies on the foreign key's delete rule, the live schema has that delete rule.
- The test is shown to fail: a temporary table with an unnamed account column turns it red.

**Schema step**

- A Place with a Listing, one without, and one that matches nobody.
- A Notice with stored values from before this change gets its IDs, and an Erasure then changes it.
- A second boot changes nothing.

**Existing tests**

- The merge and deletion suites insert a Place by hand with a name only. They have to store the author's ID too, or announce a real Contest. Their expected results don't change.
- The merge test for an unknown foreign key keeps its expected result.

**Bug tests**

- Each row of the Problem Statement table, and the results Notice, gets a test that is written first and fails on main.

**Prior art**: the merge suite, the account deletion suite, the username rename suite, the Event transitions suite for announced Contests, and the boot schema suite.

## Out of Scope

- Names that people typed into comments, descriptions, Listings or their own messages.
- The Discord bot's data. It uses Discord user IDs and has its own `/forget-me`.
- A plain-text Notice that names an account whose Place a Podium edit took away. Nothing links the two.
- Names in Notices other than the results Notice.
- Letting unflagged accounts rename.
- Undoing a merge or an Erasure.
- The GLOSSARY text for a shared **Place**, which says 1, 1, 3 while the code uses 1, 1, 2.
- The other candidates of the review.

## Further Notes

- The user approved the rules on 2026-12-22 and the test seams the same day.
- Production on 2026-12-22, read-only: 8 Places, and each stored name equals its account's current name. Seven have a Listing. The eighth has none, and its name matches one account that is older than the Place and has no rename, merge or Erasure on record. So the step links all 8.
- Production has two results Notices, both plain text. All 8 names stand in the exact phrase.
- No Report was open on production, so the one past merge left no Report to repair.
- 451 accounts are flagged for a rename, and 24 renames are done. None of the 24 left an old name on a Podium.
- A Contest is live in production until 2026-12-25 18:00 UTC. The change can ship before or after its results.
- The deploy has a schema step, so it needs a backup, and a policy change, so it needs a publish.
