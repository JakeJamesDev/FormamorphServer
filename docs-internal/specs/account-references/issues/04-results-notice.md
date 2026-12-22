# 04: The results Notice follows the Podium

Status: ready-for-human
Blocked by: 03
Recommended model: Claude Opus 5.6 (`claude-opus-5-6`)
Reasoning effort: high
Model rationale: Named risk, migration: the schema step rewrites stored values of sent Notices, and the plain-text rule changes text that staff wrote, in every inbox.

## What to build

The results Notice in every inbox shows the same author names as the Podium, after a rename, a merge or an Erasure. Each reader still gets it in their own language, and it stays quiet. In a plain-text Notice, only the author's name changes.

See "Results Notice" and the parts of "Schema step" about Notices in the spec.

## Acceptance criteria

- [x] A new results Notice stores each author's account ID with its other values. (`resultsNotice.test.js` "stores each author’s account ID with the other values")
- [x] After a rename, a merge and an Erasure, the inbox shows the new name, the kept name and "[deleted user]". This holds in English and in another language, and in the stored English text. (test "shows the Podium’s name after …", one case for each operation, read in English and Russian through the inbox route and from the stored row)
- [x] An Erasure stores the Placeholder's ID in the Notice. (test "stores the Placeholder’s ID after an Erasure")
- [x] A winner loses the Place in a Podium edit and is then erased: the Notice doesn't hold the name. (test "loses the name of an erased winner whose Place a Podium edit took away")
- [x] A read Notice stays read, a dismissed one stays dismissed, and none shows as edited. A recalled Notice changes too. (suite "a Notice that … changes stays quiet", for each operation, with stored values and in plain text)
- [x] When the Notice can't be saved, a rename, a merge and an Erasure each change nothing. The next sweep then erases the account. (suite "a Notice that can’t be saved", with a trigger that fails the write; the Erasure runs with content kept and deleted)
- [x] The merge report counts the changed Notices, and the dry run gives the same count. (test "counts the changed Notices, and the dry run counts the same")
- [x] In a plain-text Notice, the exact phrase changes and the other text stays. The phrase uses the names stored on the Place, read before the Place changes. (test "changes only the name in the phrase after …"; the rule order is mutation-tested)
- [x] A name that starts another name on the same Podium changes only its own phrase, and logs nothing. Both Listings in the test have the same name. One case uses a name with a space. (test "leaves longer names on the same Podium alone after …", for each operation)
- [x] A name in another alphabet and a name that ends in punctuation both change. A Place that still holds the name from before a rename works too. (tests "changes a name with …" and "uses the name on the Place when that is from before a rename")
- [x] A reworded phrase stays. One log line then names the Notice and the Event, and doesn't hold the username. A dry run of a merge logs it too. (suite "a reworded phrase in a plain-text Notice")
- [x] The schema step fills the IDs in Notices that store values, from the Contest's Places. In the boot that adds the Place column, an entry whose Place a Podium edit took away takes the account with exactly that name. (`placementAuthors.test.js` "takes the IDs of the Places, then in the boot that adds the column the exact name")
- [x] A Notice written without IDs after the step gets them at the next boot. A second boot changes nothing, also after an Erasure. (tests "gets its IDs at a later boot, by the Places only" and "links it, an Erasure then finds it, and the next boot changes nothing")
- [x] When the step stores the Placeholder's name on a Place, the results Notice loses the old name too, in stored values and in the exact phrase of a plain-text Notice. It uses the name that the Place held before. (suite "a results Notice after an older release erased a renamed author")
- [x] The step logs how many Notice entries it linked and how many it couldn't, with the IDs of those Notices. After the first boot, it logs only when it links at least one. (the log lines are asserted in `placementAuthors.test.js`; see the Landed section for one boot that also logs)
- [x] The test for an erased name in the results Notice fails on main. (the suite ran on the code of `7f0b814` and failed on the name in the Notice)
- [x] The **Account references** section of the internal server docs covers the results Notice, and what to do when the log names one. (`docs-internal/server.md`; the new rollback query ran against a scratch database)

For you: just before the deploy, check again that each stored Podium name equals its account's current name. The spec's Further Notes say what to do when one doesn't.

## Landed

Three rulings of the spec session are in the build. An entry with the ID of an account that is gone gets the
Placeholder's ID and name. The phrase and the check for a left name cover the subject too. A longer Listing name that
holds the username isn't logged.

The review found two silent cases, both fixed. A typed "--" beside a name hid it. And a boot that links only Places now
also logs the Notice entries that it couldn't link, because the older release can have erased that name on the Place.

For ticket 05: `changePlainTexts` and `storeValues` in `src/utils/resultsNotice.js` show how to change a sent Notice.

**Not verified**

- The step on a copy of the production database. Its tests build the Podium table as it was before the step.
- A plain-text Notice when the older release already wrote "[deleted user]" on the Place. The old name is then on no
  Place, so the boot can't find it or log it. The rollback query in the server docs lists that Notice.

**For you**

- Just before the deploy, check again that each stored Podium name equals its account's current name. The spec's Further Notes say what to do when one doesn't.
