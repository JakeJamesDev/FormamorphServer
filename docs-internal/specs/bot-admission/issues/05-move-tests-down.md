# 05: Move the rule tests down

Status: ready-for-human
Blocked by: 04
Recommended model: Claude Sonnet 5.5 (`claude-sonnet-5-5`)
Reasoning effort: medium
Model rationale: No named risk: it deletes Bot core test cases that Bot admission rows already cover, under the spec's keep-rules. No production code changes.

## What to build

The who-rules are tested once, at Bot admission. Bot core cases that only repeat a rule go. The Bot core keeps the tests that prove it asks Bot admission, the race tests, and the order tests.

See "Testing Decisions" in the spec, from "Moving tests down" to "Mutation checks".

## Acceptance criteria

- [x] Each deleted Bot core case is listed in the landing with the Bot admission row that covers the same rule and outcome. (table below)
- [x] At least one Bot core test per ask proves the core acts on a stay-out and on a go. (first: "stays silent for %s" and "answers a #help question"; second: "makes her drop the answer" and "gets its answer when the player turned it on while she wrote"; 👎: "pings nobody when the user replied" and "replies to the answer in the thread")
- [x] Every Bot core test that changes rows during a fake model call stays: one each for deleted, held, handed off and ignored. (no such test was deleted; handed off is "after a hand-off in a thread", per the spec session's ruling)
- [x] The two order tests from ticket 01 stay. (`discordBotAdmissionOrder.test.js`)
- [x] The Bot admission test files share one set of fixture helpers. Ticket 02 copied a few from the first-ask file. (`tests/discordBotAdmissionFixtures.js`)
- [x] No production file changes. (the diff holds test files only)
- [x] The full suite time is reported before and after. (before 100.9s, after 58.3s)

## Landed

| Deleted Bot core case | Bot admission row that covers it |
|---|---|
| Conversations takeover, a reply to the player | `held`, a channel run the user is in |
| Conversations takeover, a reply to the bot in that conversation | `held`, a run the user joined by a reply to a post of the bot |
| Conversations, holds a player who replies to one of the user's messages | `held`, a channel reply to the user; and a run that holds a reply of the player to the user |
| Core, silent for a one-word message | `too_short`, an uncalled short message with no image |
| Core, silent for a short message with no image | `too_short`, an uncalled short message with no image |
| Ignore, gets no ⏳ over a limit | `ignored`, an ignored player who does not call (the order test keeps the limit) |
| Ratings, pings nobody when the user posted in the thread | 👎 `held`, a thread the user posted in |

Suite time: before 100.9s, with 3 timeouts or time bounds missed in files this ticket does not touch. After 58.3s, 5704 passed. The difference is machine load.

Each rule of each ask was broken once, and a Bot admission test went red. Each ask's use in the Bot core was broken once, and the second ask was moved before the routing once. A Bot core test went red each time.

**Not verified**

- None.

**For you**

- None.
