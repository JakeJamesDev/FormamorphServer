# Spec: Bot Admission

Status: done
Status note: Closed 2026-12-16. Tickets 01–05, last landing 0507f55. Review: spec text corrected; two comments fixed in d4ba778. Gates green on 2026-12-16: 5,710 tests in 67.6 s. Not deployed.
Spec session: bot-admission — spec

Server work only. Uses the Discord bot words of GLOSSARY.md: Bot core, **Bot admission**, Help thread, Held thread, Call to the bot, Hand-off mark, Asker, Rating, `/ignore-me`, Limit slot, Bot ceiling pause. Comes from the 2026-12-16 architecture review, candidate 1.

## Problem Statement

The rules that decide whether Morphie answers a message are spread through the Bot core.

- About 25 early returns over 8 functions decide one question: may the bot answer this message, and on what terms?
- The same rule is read in more than one place. `/ignore-me` is read three times in one answer. The Held thread check has three call sites. The Hand-off mark is read in two places. The short-message bar is applied before the models and again during routing.
- Part of the rule set lives in the conversation helpers. "A reply to the user is talking to the user" and the Held thread test sit beside the code that builds the conversation text.
- The rules run again after the models answer, in a separate helper with its own inputs.
- One rule change ("answer only the asker, or whoever calls") rewrote 369 lines of the Bot core. One new input ("the channel discussion") had to pass through four function signatures.
- The rules are tested only end to end: a fake model, a fake Discord port, and one of 13 test harnesses.

A maintainer who changes one rule must find every place it is read. A test of one rule must run the whole bot.

## Solution

A new **Bot admission** module answers the question in one place. It reads the message event, stored rows and two injected readers.

| Part | What it holds |
|---|---|
| 🤖 Bot core | Operating gates: switches, pause, Bot ceiling pause, help pack, prices, Limit slot. Thread resolution. Model calls, screening, posting. It asks Bot admission and acts on the answer. |
| 🚪 Bot admission | The who-rules of a player's live message and of a 👎: `/ignore-me`, Call to the bot, Asker, Held thread, Hand-off mark, the short-message bar. It returns a stay-out reason, or the terms to answer on. |
| 💬 Conversation helpers | Conversation building only: the thread conversation, the channel run, the discussion. They report facts about the user. They decide no held rule. |

Two who-rules stay in the Bot core, because they run before a message gets a turn:

- The user gets an answer only for a call in a thread.
- A missed message gets no answer.

Players and the user see exactly the same bot as before. Nothing changes in Discord, in the database, or in the logs.

## User Stories

1. As a maintainer, I want every who-rule of a live player message and of a 👎 in one module, so that a rule change touches one file.
2. As a maintainer, I want one call that tells me if the bot may answer a message, so that I don't read 8 functions to know.
3. As a maintainer, I want the stay-out answer to name its reason in tests, so that a test shows which rule stopped an answer.
4. As a maintainer, I want the terms to answer on (role, called, earlier, discussion, ping, messages to screen) to come from the same call, so that a new term is added in one place.
5. As a maintainer, I want the post-model check to use the same rules as the first check, so that the two cannot drift.
6. As a maintainer, I want the 👎 hand-off to use the same Held thread and Hand-off mark rules, so that a change to them covers ratings too.
7. As a maintainer, I want Bot admission to make no model call, so that its tests need no fake model.
8. As a maintainer, I want Bot admission to read only the message event, stored rows and two injected readers, so that its tests need only the scratch database.
9. As a maintainer, I want the conversation helpers to decide no held rule, so that "who may be answered" and "what the model reads" are separate concerns.
10. As a maintainer, I want the operating gates to stay outside Bot admission, so that the later metered-model work can take them without touching the who-rules.
11. As a maintainer, I want the pre-log filters (bot authors, erased messages and threads, missed messages before the last `/forget-me`) to stay out, so that Bot admission decides answers, not logging.
12. As a test author, I want table-driven cases for each who-rule, so that one row of the table names one rule and one outcome.
13. As a test author, I want to assert a reason code, so that a test fails for the right reason, not for any stay-out.
14. As a test author, I want a few Bot core tests to prove that core asks Bot admission, so that the wiring stays covered after the rule cases move down.
15. As a reviewer, I want the existing Bot core tests to stay green through the move, so that equal behavior is proven before any test is deleted.
16. As a player, I want the bot to answer my #help question exactly as before, so that the refactor is invisible to me.
17. As a player who ran `/ignore-me`, I want the bot to stay silent unless I call it, so that my choice still holds.
18. As an ignored player who calls the bot, I want my earlier channel messages screened before the bot reads them, so that unchecked text never reaches the answer model.
19. As a member who is not the asker, I want the bot to answer me in a Help thread only when I call it, so that the thread stays the asker's.
20. As the asker, I want my thread messages answered until the user steps in, so that I get help without calling the bot.
21. As the user, I want the bot to stay out of a Held thread unless called, so that my reply is not talked over.
22. As the user, I want the bot to stay out of a channel run I replied to, so that a player I am helping is not also answered by the bot.
23. As the user, I want a reply to my message to count as talking to me, so that the bot does not answer it.
24. As the user, I want no second hand-off and no second decline in a thread that has its Hand-off mark, except for a call, so that I am not pinged twice.
25. As the user, I want the bot to drop an answer when I stepped in while the models ran, so that its post never lands after mine.
26. As the user, I want the bot to drop an answer when the player was ignored or the message deleted while the models ran, so that late changes are respected.
27. As the asker, I want my 👎 to call the user once per thread, so that a bad answer gets a human.
28. As the asker, I want no second hand-off after my 👎 when the thread already had one, so that the user is not pinged twice.
29. As a member who is not the asker, I want my 👎 to call nobody, so that only the asker can ask for the user.
30. As the user, I want a 👎 in a Held thread to call nobody, so that I am not pinged where I already am.
31. As the asker, I want a 👎 I took back to call nobody, so that a misclick does not ping the user.
32. As a player, I want a short message with no image to get no answer unless I call the bot, so that "thanks" or "ok" gets no reply.
33. As a player, I want a short message with an image to pass the short-message bar, so that a screenshot question is read.
34. As a player who replies into an older message, I want to be pinged in the thread, so that I see the answer Discord did not tell me about.
35. As a player who mentions the bot in the channel, I want no channel discussion added, so that my call is read on its own.
36. As the asker, I want the bot to still answer a question it can answer after the Hand-off mark, so that one hand-off does not end my help.
37. As a player whose channel message joined my Help thread, I want my mention of the bot to count as a call there, so that it is answered in a Held thread too.
38. As a player whose image could not be read, I want my short message to stay unanswered unless I called the bot, so that the bar holds after a failed read or an edit.
39. As a player who called the bot, I want my call to stand when the post I replied to is erased while the models run, so that the answer still posts.
40. As a player who ran `/ignore-me`, I want no ⏳ on my uncalled message when I am over the limit, so that the bot stays fully silent.
41. As the user, I want a stay-out to start no Bot ceiling pause and send no alert, so that a message the bot would not answer changes nothing.
42. As the user, I want an answer only when I call the bot in a thread, so that my other posts hold the thread and are not answered.
43. As a player, I want no late answer to a message the bot missed, so that an old question is not answered out of time.
44. As a maintainer, I want the short-message bar defined once and used before the models and during routing, so that the two uses cannot drift.
45. As a maintainer, I want the second ask to reuse what the first ask decided about the call, so that a row deleted during the model run cannot change it.
46. As a maintainer, I want the conversation helpers to report facts about the user and Bot admission to decide, so that no run-building code is copied.
47. As a test author, I want a Bot core test for each post-model outcome that changes rows during the model call, so that the place of the second ask stays proven.

## Implementation Decisions

### The module

- A new Bot admission module beside the Bot core. The Bot core creates it once.
- It makes no model call and writes nothing. It reads stored rows through the existing Discord models.
- The Bot core keeps its interface (`createBotCore`, `perform`). Bot admission is an internal seam of the bot, with its own tests.

Bot admission gets three things at creation:

| Given | Why |
|---|---|
| The settings reader | The user's id |
| A reader of the bot itself: its account id and the strings that mention it | The call test needs them. The Bot core learns them only when it is ready. |
| A reader of the messages still waiting their turn | The post-model held check reads them |

Each ask also reads its message event: its id, author, channel and parent, the content, the images, the reply target and who wrote the reply target.

### Three asks

| Ask | Input | Answer |
|---|---|---|
| Before the models | A message event and its Help thread id, or none | A stay-out reason, or an admission |
| After the models | The admission, the routed kind, and the joined message ids | Stay out with a reason, or go |
| On a 👎 | The rating and its thread id | A stay-out reason, or go |

- The admission holds the terms and the second ask. The second ask needs no message, no thread id and no `called` from the caller.
- The second ask uses the `called` of the first ask for the held and hand-off rules. It does not test the call again for them.
- The second ask reads the ignored rule fresh, with a fresh call test, as today.

The terms of the first ask:

- **role**: `asker`, `member` or `user`.
- **called**: a Call to the bot by a message that has a Help thread row. The message is in the thread, or it is a channel message that joined the thread.
- **earlier**: the conversation the check reads (the thread conversation, or the channel run).
- **discussion**: the channel discussion. It is empty when the message has a thread, and when the message mentions the bot or replies to its post.
- **pingPlayer**: the message reached its thread by a reply to an older message. Always false for role `user`; the Bot core passes it through as is.
- **toScreen**: the current channel run of an ignored player before the call. It is given only when the message has no thread and `earlier` is empty. It can hold messages a check already read.

How the Bot core uses `toScreen`:

- It screens the messages that no check has read.
- It adds the clean ones to `earlier`.
- It passes the ids of the clean ones into the second ask as the joined ids.
- `discussion` is always empty when `toScreen` is given.

Bot admission also gives two tests to the Bot core:

| Test | Used by the Bot core for |
|---|---|
| The call test | The user's own messages path |
| The short-message bar | Routing: after a failed image read, and after an edit that removed every image |

The bar is one predicate. A call passes it. An uncalled short text fails it. The first ask adds that a readable image passes it.

### Reason codes

Each stay-out returns one short code. The Bot core does not log them and does not send them anywhere. Tests assert them.

| Code | Asks | When |
|---|---|---|
| `deleted` | Before, after | The message row is gone |
| `no_thread` | Before, 👎 | A thread message whose Help thread has no row, or a 👎 whose thread has no row |
| `ignored` | Before, after | The author ran `/ignore-me` and did not call the bot |
| `too_short` | Before | Uncalled, under the short-message bar, and no image |
| `not_asker` | Before, 👎 | Uncalled in a thread by a member who is not the asker, or a 👎 by someone who is not the asker |
| `held` | Before, after, 👎 | Uncalled in a Held thread or a held channel run, or the user stepped in while the models ran, or a 👎 in a Held thread |
| `handed_off` | After, 👎 | The thread has its Hand-off mark: after the models for an uncalled non-answer kind, or on a 👎 |
| `rating_gone` | 👎 | The 👎 was taken back while it waited |

- No rule tests the Hand-off mark before the models. An uncalled message in a marked thread still runs the models and still gets an answer.
- A 👎 whose answer has no thread id gets no ask. The Bot core resolves the thread first and stops there.
- The implementer may split or rename a code if a rule needs it. Each code must still name one rule.

### What moves, what stays

- **Moves into Bot admission:** the asker and Held thread test, the ignored test, the call test, the short-message bar, the post-model silence test, the waiting-message lookup, the older-message ping test, the choice of `toScreen` and `discussion`, and the who-checks of the 👎 hand-off.
- **Moves from the conversation helpers:** the Held thread test, and the decision that a channel run is held.
- **Changes in the conversation helpers:** the channel run reports two facts in place of its `held` flag. The facts are "the user is in this run" and "the message replies to the user". Bot admission reads them and decides `held`. The helpers keep building `earlier` and the discussion, and Bot admission calls them. No run-building code is copied.
- **Stays in the Bot core:** the pre-log filters, the switches, the admin pause, the Bot ceiling pause, the help pack check, the price check, the Limit slot, the screening call, the routing, the 👎's turn order and the rating's operating gates.
- **Also stays in the Bot core:** thread resolution. It writes the thread on the log row and can fetch a thread from Discord, and Bot admission writes nothing. The 👎 resolves its thread before its turn, because the thread id is the turn key.
- **Also stays in the Bot core:** the two who-rules before a turn. The user gets an answer only for a call in a thread. A missed message is joined to its thread and never answered. The first uses Bot admission's call test.
- The Bot core's in-memory waiting map stays in the Bot core. Bot admission reads it through the injected reader.

### Behavior

- No behavior change. Every reply, reaction, row, log line and Limit slot outcome stays the same.

The order is fixed, because some operating gates write rows or post:

| Path | Order |
|---|---|
| A message | The enabled switch. Then the first ask. Then the help pack, the admin pause, the Bot ceiling pause, the limit, the prices and the Limit slot. |
| A 👎 | The 👎 ask. Then the enabled switch, the admin pause and the Bot ceiling pause. |

- A stay-out from an ask starts no Bot ceiling pause, sends no alert, posts no ⏳ and takes no Limit slot.
- The order of the who-rules inside each ask stays as today.

### Suggested order

1. Bot admission with the first ask; the Bot core calls it. Existing tests stay green.
2. The second ask; the post-model checks go through it.
3. The 👎 ask; the hand-off goes through it.
4. The held decisions leave the conversation helpers; the helpers report facts.
5. Rule cases move down to Bot admission tests; duplicated Bot core cases go.

## Testing Decisions

A good test here asserts what a caller sees: the reason code or the terms from Bot admission, and the actions and rows from the Bot core. It never asserts which inner helper ran.

- **Two seams.** Bot admission's own interface, and the existing Bot core seam (`createBotCore` and `perform`). The only new fakes are the two injected readers.
- **Existing tests prove equal behavior.** All `discordBot*` test files stay green at every step before step 5. A test that needs an edit to pass is a finding, and work stops until it is discussed.
- **Table-driven Bot admission tests.** Over the real scratch database of the test context, with no fake model and no fake port. One row per rule and outcome, for each of the three asks. Every pair of ask and reason code in the table has at least one row. The terms (role, called, earlier, discussion, pingPlayer, toScreen) have rows of their own.
- **Rows the terms need.** A joined channel message that mentions the bot is `called`. A channel message with no thread that mentions the bot is not `called`, and has no discussion. `toScreen` holds a message a check already read.
- **Second-ask rows.** A test makes the first ask, changes rows, then makes the second ask. One row deletes the bot post that a call replied to, and the call still goes.
- **Moving tests down (step 5).** A Bot core rule case is deleted only when a Bot admission row covers the same rule and outcome, and every assertion in the case is that rule and its outcome. A case with other assertions stays whole. No new rows are added only to allow a deletion. Keep at least one Bot core test per ask that proves the core acts on a stay-out and on a go.
- **Never delete** a Bot core test that changes rows during a fake model call. Keep one for each post-model outcome: deleted, held, handed off and ignored. Only these tests prove that the second ask runs after the models. Handed off is the exception: it needs the routed kind, so it can only run after the models, and the existing "after a hand-off in a thread" tests count for it.
- **Order rows at the Bot core seam.** A too-short message on a day over the ceiling starts no Bot ceiling pause and sends no alert. An ignored player over the limit gets no ⏳ and no reaction row.
- **Mutation checks.** For each pair of ask and reason code, break the rule once and confirm that a Bot admission test goes red. Remove the "not called" condition of the second ask once and confirm the same. After step 5, break the Bot core's use of each ask once, and move the second ask before the routing once. Confirm that a Bot core test goes red each time.
- **Prior art.** No test reads the conversation helpers or stored rows alone today, so the row-level tests of Bot admission are a new kind. Their setup follows the scratch database setup of `discordBotConversations.test.js`. The Bot core cases that cover these rules today are in `discordBotThreads.test.js`, `discordBotIgnore.test.js` and `discordBotConversations.test.js`. The 👎 cases are in `discordBotRatings.test.js`.
- **Timing.** Each step reports the full suite time before and after. A slower run is a finding.

## Out of Scope

- The metered model (review candidate 2): price, usage record and the Bot ceiling pause around model calls.
- Making `perform` a pure adapter (candidate 3). The Hand-off mark is still written where it is today.
- Erasure (candidate 6): the gone sets and the pre-log filters.
- Image reads and their owed rules.
- The user's own messages path (`onUserMessage`), except where it already reaches the same answer code. It uses Bot admission's call test and nothing more.
- The missed-message rule.
- Any change to what the bot answers, to Discord, to the schema, or to the setting.

## Further Notes

- "Admission" alone already names the start of a Formamorph AI Call. This module is always **Bot admission**.
- `called` is true only for a message that has a Help thread row, as today. A mention in a channel message with no thread skips the discussion and lets an ignored player through, but is not `called`. Keep that difference; do not unify it here.
- A channel message that joined a thread is `called` when it mentions the bot. This is today's behavior.
- Decisions came from the 2026-12-16 grill: who-rules plus terms; the post-model ask and the 👎 ask in the module; no model calls; a waiting-message reader given at creation; the held rules leave the conversation helpers; the pre-log filters stay out; reason codes not logged; rule cases move down after equal behavior is proven.
- The 2026-12-16 review changed two mechanisms and no decision. The second ask comes with the admission of the first ask. The conversation helpers keep the facts about the user that run building needs, and Bot admission makes every held decision.
