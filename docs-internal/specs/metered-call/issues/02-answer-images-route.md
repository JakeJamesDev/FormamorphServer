# 02: The answer, the image reads and route

Status: ready-for-human
Blocked by: 01
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: high
Model rationale: Named risk, concurrency and order: `answerMessage` keeps a fixed gate order around the Limit slot and Bot admission, and a refused image read must stay owed. Four intended behavior changes land here.

## What to build

The answer and both image-read paths become metered calls. `route`, `answerMessage` and the 👎 hand-off ask the probe in place of their hand-built gates and `ceilingPaused` calls. A refused image read stays owed. Players see the same bot, apart from the spec's four intended changes.

See the answer, image-read, `answerMessage`, `route` and 👎 rows of "Callers", the image-read rows of "Probe roles" and "A refused call", and the Solution table's four changes in the spec. The note keeper and the saved answers belong to ticket 03.

## Acceptance criteria

- [x] The answer is a metered call with role `answer` and a message subject. A refused answer posts no reply and gives the Limit slot back. ✔ `answer()` calls `meter.call` with role `answer`; `discordBotMeteredCalls.test.js` "the answer call" asserts no reply and no limit row.
- [x] Both image-read paths are metered calls with role `imageRead` and a message subject. The image-read helper takes the meter in place of a model and a record callback. ✔ `readImages({ meter, message, … })` serves `readOf` and `readLoggedImages`; no `model` or `record` option is left.
- [x] The image-read helper returns a refused status apart from read, explicit and failed. ✔ `images.js` returns `{ status: 'refused' }`; mutation (refused as failed) turns the owed test red.
- [x] A refused logged image read stays owed, also on the hourly recheck. (Bot core test that changes the setting after the probe) ✔ "an owed image read the setting refuses after the probe" (switch-off during the fetch); mutations of the refused branch and of the helper status go red.
- [x] A refused image read of a new message stores no transcription and no explicit mark, and `route` stops with no reply. ✔ "stops at a refused read even when the switch is back on right after it" and the ignored-player rows check `transcription` and `screen` null; removing `outcome === 'refused'` goes red.
- [x] `answerMessage` asks the probe with roles `check` and `answer` after Bot admission and the help pack test and before the limit test, in place of its hand-built gate and price test. The switched-off test before Bot admission stays a plain setting read. ✔ Read in `answerMessage`; removing the probe turns "the answer model unpriced" and the existing "answers nothing when claude-sonnet-5-5 has no price" red.
- [x] `route` asks the probe with no roles in place of each `ceilingPaused` test. A check that crosses the ceiling still posts no decline and no answer. ✔ All three `route` tests are `meter.probe()`; the existing ceiling-crossing tests stay green; removing the post-check probe turns the decline and hand-off rows red.
- [x] The 👎 hand-off asks the probe with no roles. ✔ `callAfterMiss` uses `meter.probe()`; removing it turns two existing 👎 tests red.
- [x] The owed-read loop and a logged image read ask the probe with role `imageRead`. Question screening asks it with role `check`. ✔ Read in `readOwed`, `readLoggedImages` and `screenQuestions`; removing the `readLoggedImages` probe turns the owed test red.
- [x] Bot core tests for the four intended changes: a switch-off between the check and the answer stops the answer call; a switch-off or an admin pause during the check posts no decline and no hand-off; an ignored player's earlier posts cross the ceiling with none clean, and no image read runs; a message over the limit with an unpriced model gets no ⏳. ✔ `discordBotMeteredCalls.test.js`: one describe per change, each with a control row where one applies; 8 of its rows fail against the base sources.
- [x] The Bot core calls `ceilingPaused` nowhere outside the meter, apart from the saved answers' record callback that ticket 03 removes. ✔ `grep ceilingPaused src/discordBot/core.js` shows only the import and the saved answers' record callback.
- [x] Apart from the four intended changes, all existing `discordBot*` test files stay green with no edit. A test that needs another edit is sent to the spec session, and work stops until it is answered. ✔ 23 existing `discordBot*` files green with no edit (`git diff 6037d65 --stat -- tests` lists only the new file).
- [x] The full suite time is reported before and after. ✔ Before 64.78s (5782 tests); after 67.75s (5797 tests, gate run).

## Landed

**Not verified**
- None.

**For you**
- Nothing a player sees changes, apart from the spec's four intended edge cases. They are covered by Bot core tests only.

Notes:
- Four probes survive mutation: `route`'s probe before the edit's second check, `answerMessage`'s `before` probe, and the probes in `readOwed` and `screenQuestions`. Each one duplicates the gate of the metered call that comes next, so no test can tell them apart. They stay as the spec session ruled.
- `mayRead` is `() => meter.probe(['check'])` until ticket 03. The JSDoc in `notes.js` and `savedAnswers.js` still names a `(config)` argument, which is now ignored. Ticket 03 removes both.
- Review: two Opus agents (Standards and Spec). Fixed: one missing space, and the untested `refused` stop in `route` (new test).
