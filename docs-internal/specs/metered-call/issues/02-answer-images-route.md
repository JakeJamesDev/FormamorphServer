# 02: The answer, the image reads and route

Status: ready-for-agent
Blocked by: 01
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: high
Model rationale: Named risk, concurrency and order: `answerMessage` keeps a fixed gate order around the Limit slot and Bot admission, and a refused image read must stay owed. Four intended behavior changes land here.

## What to build

The answer and both image-read paths become metered calls. `route`, `answerMessage` and the 👎 hand-off ask the probe in place of their hand-built gates and `ceilingPaused` calls. A refused image read stays owed. Players see the same bot, apart from the spec's four intended changes.

See the answer, image-read, `answerMessage`, `route` and 👎 rows of "Callers", the image-read rows of "Probe roles" and "A refused call", and the Solution table's four changes in the spec. The note keeper and the saved answers belong to ticket 03.

## Acceptance criteria

- [ ] The answer is a metered call with role `answer` and a message subject. A refused answer posts no reply and gives the Limit slot back.
- [ ] Both image-read paths are metered calls with role `imageRead` and a message subject. The image-read helper takes the meter in place of a model and a record callback.
- [ ] The image-read helper returns a refused status apart from read, explicit and failed.
- [ ] A refused logged image read stays owed, also on the hourly recheck. (Bot core test that changes the setting after the probe)
- [ ] A refused image read of a new message stores no transcription and no explicit mark, and `route` stops with no reply.
- [ ] `answerMessage` asks the probe with roles `check` and `answer` after Bot admission and the help pack test and before the limit test, in place of its hand-built gate and price test. The switched-off test before Bot admission stays a plain setting read.
- [ ] `route` asks the probe with no roles in place of each `ceilingPaused` test. A check that crosses the ceiling still posts no decline and no answer.
- [ ] The 👎 hand-off asks the probe with no roles.
- [ ] The owed-read loop and a logged image read ask the probe with role `imageRead`. Question screening asks it with role `check`.
- [ ] Bot core tests for the four intended changes: a switch-off between the check and the answer stops the answer call; a switch-off or an admin pause during the check posts no decline and no hand-off; an ignored player's earlier posts cross the ceiling with none clean, and no image read runs; a message over the limit with an unpriced model gets no ⏳.
- [ ] The Bot core calls `ceilingPaused` nowhere outside the meter, apart from the saved answers' record callback that ticket 03 removes.
- [ ] Apart from the four intended changes, all existing `discordBot*` test files stay green with no edit. A test that needs another edit is sent to the spec session, and work stops until it is answered.
- [ ] The full suite time is reported before and after.
