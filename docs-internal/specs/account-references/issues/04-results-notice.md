# 04: The results Notice follows the Podium

Status: ready-for-agent
Blocked by: 03
Recommended model: Claude Opus 5.6 (`claude-opus-5-6`)
Reasoning effort: high
Model rationale: Named risk, migration: the schema step rewrites stored values of sent Notices, and the plain-text rule changes text that staff wrote, in every inbox.

## What to build

The results Notice in every inbox shows the same author names as the Podium, after a rename, a merge or an Erasure. Each reader still gets it in their own language, and it stays quiet. In a plain-text Notice, only the author's name changes.

See "Results Notice" and the parts of "Schema step" about Notices in the spec.

## Acceptance criteria

- [ ] A new results Notice stores each author's account ID with its other values.
- [ ] After a rename, a merge and an Erasure, the inbox shows the new name, the kept name and "[deleted user]". This holds in English and in another language, and in the stored English text.
- [ ] An Erasure stores the Placeholder's ID in the Notice.
- [ ] A winner loses the Place in a Podium edit and is then erased: the Notice doesn't hold the name.
- [ ] A read Notice stays read, a dismissed one stays dismissed, and none shows as edited. A recalled Notice changes too.
- [ ] When the Notice can't be saved, a rename, a merge and an Erasure each change nothing. The next sweep then erases the account.
- [ ] The merge report counts the changed Notices, and the dry run gives the same count.
- [ ] In a plain-text Notice, the exact phrase changes and the other text stays. The phrase uses the names stored on the Place, read before the Place changes.
- [ ] A name that starts another name on the same Podium changes only its own phrase, and logs nothing. Both Listings in the test have the same name. One case uses a name with a space.
- [ ] A name in another alphabet and a name that ends in punctuation both change. A Place that still holds the name from before a rename works too.
- [ ] A reworded phrase stays. One log line then names the Notice and the Event, and doesn't hold the username. A dry run of a merge logs it too.
- [ ] The schema step fills the IDs in Notices that store values, from the Contest's Places. In the boot that adds the Place column, an entry whose Place a Podium edit took away takes the account with exactly that name.
- [ ] A Notice written without IDs after the step gets them at the next boot. A second boot changes nothing, also after an Erasure.
- [ ] When the step stores the Placeholder's name on a Place, the results Notice loses the old name too, in stored values and in the exact phrase of a plain-text Notice. It uses the name that the Place held before.
- [ ] The step logs how many Notice entries it linked and how many it couldn't, with the IDs of those Notices. After the first boot, it logs only when it links at least one.
- [ ] The test for an erased name in the results Notice fails on main.
- [ ] The **Account references** section of the internal server docs covers the results Notice, and what to do when the log names one.

For you: just before the deploy, check again that each stored Podium name equals its account's current name. The spec's Further Notes say what to do when one doesn't.
