# 03: The Player note and the summary

Status: ready-for-human
Blocked by: 02
Recommended model: Claude Sonnet 5.5 (`claude-sonnet-5-5`)
Reasoning effort: medium
Model rationale: No named risk: two callers move to the meter that tickets 01 and 02 built and proved. The spec settles each refusal and probe role, and the existing note and summary tests check the result.

## What to build

The Player note and the Saved answer summary become metered calls. The `mayRead` callback and the summary's record callback go, so every Discord bot model call now goes through the meter. A refused summary counts no try and sets no retry time.

See the note keeper and summary rows of "Callers", "Probe roles" and "A refused call" in the spec.

## Acceptance criteria

- [x] The Player note is a metered call with role `note` and a player subject whose work start is before the checks of unread posts. ✔ Read in `notes.js`: `since` is `startedAt`, set before the unread loop. No Bot core test can tell the start time apart, because a `/forget-me` also deletes the posts the note reads. The meter tests cover the link rule.
- [x] The note keeper's usage link goes to the meter. It keeps its own forgotten test for writing the note itself. ✔ `notes.js` has no `DiscordUsage` call; `isForgotten` still stops the write. Existing note tests are green.
- [x] The summary is a metered call with role `summary` and no subject. The Bot core's record callback for it is gone. ✔ Read in `savedAnswers.js` and `core.js`.
- [x] The note keeper and the saved answers ask the probe with the roles of the spec's "Probe roles" table. The summary's probe stays before the steps that count a try. ✔ Spec review confirmed roles and order; "a summary paused after an image read failed" goes red without the summary probe.
- [x] `mayRead` is gone, and nothing outside the meter calls `ceilingPaused`. The note keeper's and the saved answers' doc comments no longer name it or its ignored `(config)` argument. ✔ `grep` over `src/discordBot`.
- [x] A refused note writes no note and no usage row. ✔ `discordBotMeteredNoteSummary.test.js`, "writes no note and no usage row"; red on the base code.
- [x] A refused summary counts no try and sets no retry time, and the thread stays due or owed. (Bot core test that changes the setting after the probe) ✔ "counts no try and sets no retry time, and the next run writes it"; mutation (refused as failed) goes red.
- [x] The summary's screening keeps the `gated` stop that ticket 01 added for a refused check. With `mayRead` gone, a test now tells that stop apart. ✔ "stops there, though the next read allows calls again"; goes red without the stop.
- [x] All existing `discordBot*` test files stay green with no edit. A test that needs an edit is sent to the spec session, and work stops until it is answered. ✔ `git diff afe3a05 --stat -- tests` lists only the new file.
- [x] The full suite time is reported before and after. ✔ Before 57.6s (5798 tests); after 56.6s (5804, gate run).

## Landed

**Not verified**
- None.

**For you**
- Nothing a player sees changes. The refusal cases are covered by Bot core tests only.

Notes:
- Ruling from the spec session: a gated or refused image read now returns `gated`, and a summary's screening stops there with no try. The owed-read loop and the pair read behave as before. Two tests cover both returns.
- Three probes survive mutation: the screening's `check` probe and the note keeper's `check` and `note` probes. Each repeats the gate of the metered call that comes next, so no test can tell them apart.
- Review: two Opus agents (Standards and Spec). Fixed: the gated image read, a test file name, two doc comments and one test comment.
- Three gate runs failed on time limits in tests outside this change while another checkout's tests ran. The next two runs passed.
