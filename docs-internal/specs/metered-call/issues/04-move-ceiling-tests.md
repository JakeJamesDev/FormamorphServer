# 04: Move the ceiling tests down

Status: ready-for-human
Blocked by: 03
Recommended model: Claude Sonnet 5.5 (`claude-sonnet-5-5`)
Reasoning effort: medium
Model rationale: No named risk: it deletes Bot core test cases that meter rows already cover, under the spec's keep-rules, like Bot admission ticket 05. No production code changes.

## What to build

The ceiling, alert, price and gate rules are tested once, at the meter. Bot core cases that only repeat one of those rules go. The Bot core keeps the tests that prove each entry point asks the meter or the probe.

See "Testing Decisions" in the spec, from "Moving cases" to "Keep".

## Acceptance criteria

- [x] Each deleted Bot core case is listed in the landing with the meter row that covers the same rule and outcome. ✔ table under "Landed".
- [x] A case is deleted only when every assertion in it is that rule and its outcome. A case with other assertions stays whole. ✔ diff read; the no-verdict alert case stays, it also asserts no reply.
- [x] At least one Bot core test per entry point proves a gated bot gives no reply: a message, a 👎, the note keeper, the summary, an owed image read, question screening, and the image read of a new pair. ✔ list under "Landed".
- [x] The Bot core test that a check crossing the ceiling posts no decline stays. ✔ none existed; added "posts no decline when the check that found explicit text reaches it", red with `route`'s probe removed.
- [x] The Bot core tests of the four intended changes and of the three refused calls stay. ✔ no diff in `discordBotMeteredCalls`, `discordBotMeteredNoteSummary`, `discordBotRefusedCheck`.
- [x] No production file changes. ✔ `git diff --stat` shows three test files.
- [x] The full suite time is reported before and after. ✔ before 54.8 s (5804 passed, 6 skipped), after 51.9 s (review gate run).

## Landed

My own read replaced the two review agents (63 changed lines, medium effort).

| Deleted Bot core case | Meter row |
|---|---|
| Core: "answers nothing when %s has no price" (2 rows) | "the probe": "says no for a role whose model has no price" |
| Core: "answers nothing with no ceiling set" | "the gate": "no ceiling set"; "the probe": "says no without a ceiling" |
| Core: "pauses the bot when the day reaches it, and alerts the admins once" | "starts the pause and alerts once on the call that reaches it, and refuses the next" |
| Memory: "is not written while the day is over the ceiling" | "refuses a call on a day over the ceiling" |
| Threads: "gets no answer made when the check of their post reaches the spend ceiling" | "starts the pause and alerts once on the call that reaches it, and refuses the next" |

Gated bot, no reply, by entry point:

- Message: Core "stays silent while disabled, while paused, and before a help pack loads".
- 👎: Ratings "while the bot is %s is stored without the line".
- Note keeper: SavedAnswers "is not written when the bot is paused during the checks".
- Summary: SavedAnswers "a summary that cannot run".
- Owed image read: MeteredCalls "an owed image read the setting refuses after the probe".
- Question screening: Memory "is not checked while the bot is paused".
- Image read of a new pair: PairImages "a gated or failed pair-time read".

**Not verified**: nothing.

**For you**: nothing.
