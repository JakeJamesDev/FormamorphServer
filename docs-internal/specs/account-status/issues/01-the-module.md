# 01: The Account status module

Status: ready-for-human
Blocked by: None (can start immediately)
Recommended model: Claude Sonnet 5.5 (`claude-sonnet-5-5`)
Reasoning effort: medium
Model rationale: No named risk: a behavior-preserving move of the existing lift, sweep and constants, with the timed-suspension and suspended-access suites as the check. The spec settles every design choice.

## What to build

A new **Account status** module with the read side of its interface: Read one account, Is suspended, UTC minute, Lift all due and the Not-suspended-now condition. Every caller that already lifts or already decides on suspension moves onto it. Players and staff see no change.

See "The module" and "Callers" in the spec. The staff status change belongs to ticket 04. The Patreon link, the Anonymous Like, the Supporter wall and the linked-accounts list belong to tickets 02 and 03.

## Acceptance criteria

- [x] The module takes in today's suspension constants and helpers, the shared lift and the sweep. The old modules go away or become private to it. (`src/utils/accountStatus.js`; three files deleted, no reference left)
- [x] `protect` reads through the module, asks Is suspended, and keeps its own refusal body with the end from UTC minute. Its gate order is unchanged. (suspended-access suite; diff read)
- [x] Sign-in, the public profile by id and by name, the name-mention lookup and the staff target lookup lift through the module. (timed-suspensions and mention suites; diff read)
- [x] `shownPublicly` and the account-deletion check ask Is suspended. (profile and account-deletion suites; both guards broken once and caught)
- [x] The staff user list calls Lift all due before it reads. The sweep still runs at boot and every hour. (timed-suspensions "staff user list"; boot by test, hourly by reading `server.js`)
- [x] The Feedback mention search uses the Not-suspended-now condition, with a table alias and a named instant. (autocomplete suite; condition removed once and caught)
- [x] New module tests cover: lift before and after the end, lift with no end, a lift racing a renewal, two lifts logging once, Is suspended, and the condition on rows on both sides of the end and with no end. (`tests/accountStatus.test.js`)
- [x] A test proves the sweep runs at boot. (`bootSchema.test.js`, fails with the boot call removed)
- [x] The timed-suspension and suspended-access suites pass with no edits to assertions or fixtures. Import lines and old function names may change to the module's; the old files are deleted. Their rule cases stay in those suites until ticket 04. A test that needs an edit is reported to the spec session, and work stops until it is answered. (full run; only imports and names changed)

## Landed

**Not verified**

- Nothing. The hourly run of the sweep has no test, as before; `server.js` still starts it.

**For you**

- Nothing. Players and staff see no change.

One full test run failed two time limits under load (`listingBudgets`, `supporterWorldImages`). Both passed alone and in the next full run.
