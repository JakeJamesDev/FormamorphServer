# 05: Move the rule tests down

Status: ready-for-agent
Blocked by: 04
Recommended model: Claude Sonnet 5.5 (`claude-sonnet-5-5`)
Reasoning effort: medium
Model rationale: No named risk: it deletes Bot core test cases that Bot admission rows already cover, under the spec's keep-rules. No production code changes.

## What to build

The who-rules are tested once, at Bot admission. Bot core cases that only repeat a rule go. The Bot core keeps the tests that prove it asks Bot admission, the race tests, and the order tests.

See "Testing Decisions" in the spec, from "Moving tests down" to "Mutation checks".

## Acceptance criteria

- [ ] Each deleted Bot core case is listed in the landing with the Bot admission row that covers the same rule and outcome.
- [ ] At least one Bot core test per ask proves the core acts on a stay-out and on a go.
- [ ] Every Bot core test that changes rows during a fake model call stays: one each for deleted, held, handed off and ignored.
- [ ] The two order tests from ticket 01 stay.
- [ ] The Bot admission test files share one set of fixture helpers. Ticket 02 copied a few from the first-ask file.
- [ ] No production file changes.
- [ ] The full suite time is reported before and after.
