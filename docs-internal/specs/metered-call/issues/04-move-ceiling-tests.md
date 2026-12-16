# 04: Move the ceiling tests down

Status: ready-for-agent
Blocked by: 03
Recommended model: Claude Sonnet 5.5 (`claude-sonnet-5-5`)
Reasoning effort: medium
Model rationale: No named risk: it deletes Bot core test cases that meter rows already cover, under the spec's keep-rules, like Bot admission ticket 05. No production code changes.

## What to build

The ceiling, alert, price and gate rules are tested once, at the meter. Bot core cases that only repeat one of those rules go. The Bot core keeps the tests that prove each entry point asks the meter or the probe.

See "Testing Decisions" in the spec, from "Moving cases" to "Keep".

## Acceptance criteria

- [ ] Each deleted Bot core case is listed in the landing with the meter row that covers the same rule and outcome.
- [ ] A case is deleted only when every assertion in it is that rule and its outcome. A case with other assertions stays whole.
- [ ] At least one Bot core test per entry point proves a gated bot gives no reply: a message, a 👎, the note keeper, the summary, an owed image read, question screening, and the image read of a new pair.
- [ ] The Bot core test that a check crossing the ceiling posts no decline stays.
- [ ] The Bot core tests of the four intended changes and of the three refused calls stay.
- [ ] No production file changes.
- [ ] The full suite time is reported before and after.
