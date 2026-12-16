# 04: The conversation helpers report facts

Status: ready-for-human
Blocked by: 03
Recommended model: Claude Sonnet 5.5 (`claude-sonnet-5-5`)
Reasoning effort: medium
Model rationale: No named risk: the channel run swaps its held flag for two facts, and Bot admission decides held from them. The rows from tickets 01 and 02 check the result.

## What to build

The conversation helpers make no held decision. The channel run reports "the user is in this run" and "the message replies to the user", and Bot admission decides held. The Held thread test moves into Bot admission. No run-building code is copied.

See "What moves, what stays" in the spec.

## Acceptance criteria

- [x] The channel run returns the two facts in place of its `held` flag. It still returns null for a run that starts fresh, and still builds `earlier` as today. (`conversationOf` returns `userInRun` and `repliesToUser`; the `discordBot*` files pass)
- [x] The first ask decides held from the two facts and the Held thread test. The second ask keeps only the Held thread test and builds no channel run, as today. (diff read; the second ask is untouched)
- [x] The Held thread test lives in Bot admission, and no other module exports it. (`isThreadHeld` is private to `admission.js`)
- [x] The conversation helpers hold no stay-out decision. (diff read)
- [x] New Bot admission rows cover a reply to the user, a run the user is in, and a run the user is not in. (four rows in `discordBotAdmission.test.js`; dropping either fact turns its rows red)
- [x] No existing Bot core test file changes. The Bot admission test files from tickets 01 to 03 take new rows. A Bot core test that needs an edit to pass is reported to the spec session, and work stops until it is answered. (only `discordBotAdmission.test.js` changed)
- [x] The full suite time is reported before and after. (before 146.7 s, after 51.0 s)

## Landed

Review: own read in place of the two agents (under 100 changed lines, medium effort). No findings.

Suite time: before 146.7 s on a loaded machine, with 13 timeout or time-bound failures on unchanged Base. After 51.0 s, 208 files pass.

**Not verified**: nothing.

**For you**: nothing.
