# Spec: Metered Call

Status: done
Status note: Closed 2026-12-16. Tickets 01–04, last landing 608257f. Review clean; 1 gap deferred to Open Items. Gates green on 2026-12-16: 5,805 tests in 56.9 s. Not deployed.
Spec session: metered-call — spec

Server work only. Uses the Discord bot words of GLOSSARY.md: Bot core, **Metered call**, Bot admission, Bot ceiling pause, Limit slot, Worth-answering check, Image read, Player note, Saved answer, Judgment, `/forget-me`. Comes from the 2026-12-16 architecture review, candidate 1.

## Problem Statement

Every Discord bot model call repeats the same five steps by hand:

1. Check the spend gate: enabled, not paused, the model is priced, under the daily ceiling.
2. Call the model, and catch and log a failure.
3. Record usage, and decide whether the row names the player.
4. Check the ceiling again, so the call that crosses it starts the Bot ceiling pause and the alert.
5. Act on the output.

These steps run at six call sites over four modules: the check, the answer, two image-read paths in the Bot core, the Player note, and the Saved answer summary.

- `ceilingPaused` is called 12 times in the Bot core and once in the note keeper.
- The gate reaches the note keeper and the saved answers as a `mayRead` callback. `answerMessage` builds the same gate again by hand.
- Three rules decide whether a usage row names the player. The Bot core links when the message is still logged. The note keeper unlinks when `/forget-me` ran since the note's work started, or the player has no activity left. The summary never links.
- The check and the image reads do not check the ceiling again themselves. Their callers do it, in the right order, by hand. A comment in `route` guards one such order.
- Each run reads the setting once at its start. The switch, the pause, the model, the price and the ceiling of that read hold for every call of the run.
- The ceiling, alert and price cases are tested only end to end, through the whole Bot core.

A maintainer who adds a model call must copy the five steps in the right order. A test of the ceiling must run the whole bot.

## Solution

A new meter module owns the five steps. Every Discord bot model call is a **Metered call**.

| Part | What it holds |
|---|---|
| 🧮 Meter | The spend gate, the model call, the failure log, the usage record with the link rules, the ceiling check after the call, and the alert. A probe that makes no model call. |
| 🤖 Bot core, note keeper, saved answers, image reads | Prompts, schemas and output parsing. What to do with a refusal, a failure or an output. |
| ⏸️ Ceiling module | The day's pause and its alert, called only by the meter. `liftCeiling` stays for `/morphie resume`. |

Players see the same bot. Four edge cases change on purpose:

| Case | Today | After |
|---|---|---|
| The setting changes during a run (switch, pause, model, price, ceiling) | Every call of the run uses the setting read at its start | Each metered call uses the setting as it is at that call. A switch-off or a pause refuses the next call. |
| The switch or the admin pause goes on during a run, before a decline or a hand-off | The decline or the hand-off still posts. It needs no model call. | No post. The probe in `route` stops it. Accepted by the owner. |
| An ignored player's earlier posts are checked, the checks cross the ceiling, and none is clean | The image read of the new message still runs. The pause starts after it. | The image read is refused. |
| A message over the player's limit, on a day with an unpriced model | The ⏳ posts | No ⏳. The validator refuses such a setting, so only a hand-edited database has it. Accepted by the owner. |

Two things do **not** change, though the first draft listed them:

- **When the pause starts.** Today the pause and the alert already start in the run of the call that crossed the ceiling. The Bot core tests prove it. The recheck only moves into the meter.
- **Who a usage row names.** The three rules stay as they are. They only move into the meter, one per kind of subject.

## User Stories

1. As a maintainer, I want every Discord bot model call to go through one module, so that a new call cannot forget a step.
2. As a maintainer, I want the spend gate defined once, so that the switch, pause, price and ceiling rules cannot drift between callers.
3. As a maintainer, I want the `mayRead` callback gone, so that the note keeper and the saved answers have one fewer dependency.
4. As a maintainer, I want `answerMessage` to stop building the gate by hand, so that its price rule and the meter's are one rule.
5. As a maintainer, I want the meter to look like the model adapter it wraps, so that a caller swaps `model.complete` for a metered call and keeps its prompt and parsing.
6. As a maintainer, I want the meter to name a role on each call, so that it knows which model, price and usage kind apply.
7. As a maintainer, I want the meter to name a subject on each call, so that it alone decides the usage link.
8. As a maintainer, I want a refused call to return a reason, so that a caller branches on it without a try/catch.
9. As a maintainer, I want a failed call to be logged by the meter with its role, so that five copies of the same catch-and-log go away.
10. As a maintainer, I want a failed call to return a failure, so that callers keep their own fallbacks, such as the summary's retry time.
11. As a maintainer, I want the meter to read the setting at each call, so that callers stop passing config just for the gate.
12. As a maintainer, I want a probe that answers "may these roles call now?", so that a caller can stop before a step with side effects.
13. As a maintainer, I want the probe to cover "every role is priced", so that `answerMessage` claims no Limit slot it cannot use.
14. As a maintainer, I want the probe with no roles to answer "enabled, not paused, under the ceiling", so that the 👎 hand-off uses the same gate without a model call.
15. As a maintainer, I want only the meter to call `ceilingPaused`, so that the ceiling has one call site.
16. As a maintainer, I want the ceiling module kept as it is, so that its pause and alert logic and its tests stay.
17. As a maintainer, I want the usage kind mapped from the role inside the meter, so that image reads stay `check` and summaries stay `note` with no schema change.
18. As a maintainer, I want the image-read helper to take the meter in place of a model and a record callback, so that it has one dependency.
19. As a maintainer, I want each caller's behavior on a refused call written down, so that a refusal is never stored as a failure.
20. As a maintainer, I want one setting read per call to supply the model, the price and the ceiling, so that a call that ran always gets its usage row.
21. As a test author, I want to test the gate, the ceiling, the alert, the link rules and failures at the meter's interface, so that each case needs no Bot core.
22. As a test author, I want a fake model adapter and the scratch database to be enough for meter tests, so that setup stays small.
23. As a test author, I want one Bot core test per entry point that proves a gated bot gives no reply, so that the wiring stays covered.
24. As a reviewer, I want no test case dropped, only moved, so that coverage stays equal.
25. As the user, I want the alert to go out on the call that crossed the ceiling, as today, so that I learn about the pause at once.
26. As the user, I want a pause I start during an answer to stop the next model call, so that the pause takes effect at once.
27. As the user, I want `/morphie resume` to work as before, so that I can lift a pause for the rest of the day.
28. As the user, I want a check that crosses the ceiling to post no decline and no answer, so that a paused day stays silent as today.
29. As the user, I want the daily ceiling counted from the same usage rows, so that reports and the weekly summary do not change.
30. As a player, I want the bot to answer my #help question as before, so that the refactor is invisible to me.
31. As a player who ran `/forget-me` during a call, I want the usage row to name nobody, as today, so that my request holds for that call too.
32. As a player whose message was deleted during a call, I want the usage row to name nobody, as today, so that a deleted message leaves no link.
33. As a player over my limit on a paused day, I want no ⏳, so that a paused bot stays fully silent, as today.
34. As a player, I want a message whose check was refused to stay unchecked, so that a later answer can still read it.
35. As a maintainer, I want the hourly loops (owed image reads, question screening, notes, summaries) to stop when the probe says no, so that a gated run leaves its work owed, as today.

## Implementation Decisions

### The module

- A new meter module beside the Bot core. The Bot core creates it once and gives it to the note keeper, the saved answers and the image-read helper.
- It wraps the existing model adapter. It gets the settings reader, the model adapter, the clock, the alert sender and the log at creation.
- Its interface has two entries: the call and the probe.

### The call

- It takes the same request as `model.complete`, plus a **role** and a **subject**.
- Roles: `check`, `answer`, `imageRead`, `note`, `summary`. Each role maps to a model of the setting, a usage kind and a failure log line.

| Role | Model of the setting | Usage kind | Failure log line |
|---|---|---|---|
| `check` | `check` | `check` | As the check's today |
| `answer` | `answer` | `answer` | As the answer's today |
| `imageRead` | `check` | `check` | As the image read's today |
| `note` | `check` | `note` | As the note's today |
| `summary` | `check` | `note` | As the summary's today |

- Three roles share the `check` model and two share a usage kind. They stay apart for the log line, and for the follow-up that gives image reads and summaries their own usage kinds.
- The meter picks the model id from the role. Callers stop passing it.
- The subject is one of: a message (its id and author), a player (with the time the work started), or none.
- The call returns one of three results:

| Result | When |
|---|---|
| Refused, with a reason | The gate said no. No model call, no usage row. |
| Failed | The model call threw. The meter logged it with the role's line. No usage row. |
| Done, with the model's result | Usage recorded, ceiling checked again |

- Refusal reasons: switched off, admin pause, unpriced, no ceiling set, Bot ceiling pause. The implementer may name them. Each must name one rule.
- "No ceiling set" is its own reason. It starts no pause and sends no alert, as today.

### The gate

- The meter reads the setting once at each call, at the gate.
- That one read supplies the model id, the price and the ceiling for the whole call: the gate, the usage row and the ceiling check after it. A setting change during the model call applies to the next call.
- It refuses when the bot is switched off, the admin pause is on, the role's model has no price, no ceiling is set, or the Bot ceiling pause holds.

### The link rules

One rule per kind of subject. Each is today's rule.

| Subject | The row names |
|---|---|
| A message | Its player and message, only if the message is still logged when the call ends |
| A player | The player, only if no `/forget-me` ran since the work started and the player still has activity |
| None | Nobody |

- "The work started" is the time the caller gives with the subject. For the Player note it is before the checks of unread posts, not before the note call.

### After the call

- The meter records the usage row, then checks the ceiling. The call that reaches the ceiling starts the Bot ceiling pause and sends the alert once.
- Calls that run together can cross the ceiling together. They start one pause and send one alert.

### The probe

- It takes a list of roles, possibly empty.
- It answers yes when the bot is enabled, not paused, has a ceiling, is under it, and every listed role's model is priced.
- It makes no model call and records no usage.
- It can start the Bot ceiling pause and send the alert, as `ceilingPaused` does today. A day already over the ceiling is paused by the first probe that sees it.

### Callers

| Caller | Change |
|---|---|
| The check | A metered call with role `check` and a message subject. The caller keeps the verdict parsing. |
| The answer | A metered call with role `answer` and a message subject. Keeps its tools and reply building. |
| Image reads (both paths) | The image-read helper takes the meter. Role `imageRead`, a message subject. |
| The Player note | A metered call with role `note` and a player subject. Its usage link goes to the meter. It keeps its own forgotten test for the note itself. |
| The summary | A metered call with role `summary` and no subject. The core's record callback goes. |
| `answerMessage` | The probe with roles `check` and `answer`, in place of the hand-built gate and the price test. It comes after Bot admission and the help pack test, and before the limit test. The Limit slot stays as it is. |
| `route` | The probe with no roles in place of each `ceilingPaused` test. A check that crosses the ceiling still stops the route, so no decline and no answer post. |
| The 👎 hand-off | The probe with no roles. |
| Hourly loops | The probe in place of `mayRead`. A no leaves the rest owed, as today. |

The switched-off test before Bot admission stays a plain read of the setting. It is not a spend gate, and it keeps the probe after Bot admission.

### Probe roles

Each place that calls `mayRead` today asks the probe for the role of the call that comes next.

| Place | Roles |
|---|---|
| A logged image read, before it fetches the images | `imageRead` |
| The owed-read loop, before each read | `imageRead` |
| Question screening, before each check | `check` |
| The Player note, before each check of an unread post | `check` |
| The Player note, before the note call | `note` |
| A summary, before each check of a post | `check` |
| A summary, before it counts a try | `summary` |

- The summary's probe stays, and does not become a refused call. It comes before the steps that count a screening try or give the thread up. A gated run must not count a try.

### A refused call

A refusal is not a failure. The setting can change between a probe and the call, so each caller handles it.

| Caller | On refused |
|---|---|
| The check, on every path | The message's screen stays unset, never `failed`. A later check can read it. The caller gets no verdict. |
| `route` | It stops with no reply: no second check, no decline, no hand-off. |
| The image read of a new message | No transcription and no explicit mark. `route` stops with no reply. |
| A logged image read (pair, summary, hourly recheck) | The read stays owed, also on the hourly recheck. The caller gets a `gated` result apart from `failed`. A summary's screening that gets it stops as gated and counts no try. Every other caller treats it as it treats `failed`. |
| The answer | No reply. The Limit slot is given back. |
| The Player note | No note and no usage row, as a gated run today. |
| The summary | No try counted and no retry time set. The thread stays due or owed. |

- The image-read helper returns a refused status of its own, apart from read, explicit and failed.

### What stays

- The ceiling module and its pause rows. `liftCeiling` and `/morphie resume`.
- The Limit slot and its order in `answerMessage`.
- Bot admission and its order: a stay-out still starts no Bot ceiling pause.
- The `discord_usage` schema and its kinds.
- Prompts, schemas, output parsing and every log line, the failure lines too.

### Suggested order

1. The meter with the call and the probe, and its tests. Nothing uses it yet.
2. The check, the answer and both image reads go through it. `route` and `answerMessage` use the probe.
3. The note keeper and the saved answers go through it. `mayRead` and the summary's record callback go.
4. Ceiling, alert and gate cases move from the Bot core tests to the meter tests.

## Testing Decisions

A good test asserts what a caller sees: the result of a call or the probe, usage rows, pause rows and alerts from the meter; replies and rows from the Bot core. It never asserts which inner step ran.

- **Two seams.** The meter's interface, and the existing Bot core seam (`createBotCore` and `perform`). The note keeper, the saved answers and the image-read helper stay tested through the Bot core.
- **Meter tests.** A fake model adapter and the scratch database. Rows for:
  - each refusal reason, the no-ceiling one with no pause row and no alert;
  - a failure, and a done call;
  - each role's model, usage kind and log line;
  - each subject's link rule: still there, deleted during the call, forgotten during the call, forgotten before the call but after the work started;
  - the ceiling crossed by this call, and a second crossing (one alert);
  - two calls that run together and cross together: one pause row, one alert;
  - the price removed during the call: the row uses the price read at the gate;
  - the probe with no roles, some roles and an unpriced role;
  - a yes from the probe, then a setting change, then a refused call.
- **Existing tests prove equal behavior.** All `discordBot*` test files stay green at steps 1–3, apart from the intended changes. A test that changes for another reason is a finding, and work stops until it is discussed.
- **Tests that exist and must stay green.** A check that reaches the ceiling alerts on that call, also with no verdict. A note whose player ran `/forget-me` during the call names nobody. They are not new.
- **Intended changes get Bot core tests.**
  - A switch-off between the check and the answer stops the answer call.
  - A switch-off or an admin pause during the check posts no decline and no hand-off.
  - An ignored player's earlier posts cross the ceiling and none is clean: no image read runs.
  - A message over the limit with an unpriced model gets no ⏳.
- **A refused call gets Bot core tests.** The setting changes after the probe, in each case:
  - a refused check leaves the screen unset, and a later answer checks the message again;
  - a refused hourly image read stays owed;
  - a refused summary counts no try and sets no retry time.
- **Moving cases (step 4).** A Bot core ceiling, alert or price case is deleted only when a meter row covers the same rule and outcome, and every assertion in the case is that rule. Keep at least one Bot core test per entry point that proves a gated bot gives no reply: a message, a 👎, the note keeper, the summary, an owed image read, question screening, and the image read of a new pair.
- **Add** a Bot core test that a check crossing the ceiling with an explicit verdict posts no decline. No such test existed before this work. It proves `route` still asks the probe.
- **Mutation checks.** Each once, and confirm that a test goes red:

| Remove or change | Goes red |
|---|---|
| The ceiling check after the call | A meter test |
| The gate | A meter test |
| A link rule | A meter test |
| The probe in `route` | A Bot core test |
| The probe in `answerMessage` | A Bot core test |
| Refused treated as failed in the image-read helper | A Bot core test |
| Refused treated as failed in the check | A Bot core test |

- **Prior art.** `discordBotCore.test.js` holds most ceiling and alert cases today. `discordBotMemory.test.js` covers notes, and `discordBotSavedAnswers.test.js` covers summaries. The ceiling module's tests stay. Bot admission's table-driven tests over the scratch database are the model for the meter tests.
- **Timing.** Each step reports the full suite time before and after. A slower run is a finding.

## Out of Scope

- Screening (review candidate 2): the separate "needs a check" rules in the Bot core, the note keeper and the saved answers.
- Making `perform` a pure adapter (candidate 3).
- Separate usage kinds for image reads and summaries. That needs a schema step and may change reports; it is a follow-up.
- The Limit slot, the help pack check and Bot admission.
- The Formamorph AI proxy's own metering. It is a different process and a different setting.
- Any change to prompts, models, prices or the setting's shape.

## Further Notes

- Decisions came from the 2026-12-16 grill: all five calls; the whole spend gate in the meter; one place for the link rules; a ceiling check after every call; the interface mirrors `model.complete`; a probe with no model call; the meter catches failures; usage kinds unchanged; setting read per call; the ceiling module kept for the meter only; ceiling cases move to meter tests; two test seams; `route` keeps stopping after a crossing through the probe.
- `MODEL_ROLES` in the setting config stays `answer` and `check`. The meter's roles are call roles, not setting roles.
- The adversarial review of 2026-12-16 added: the refused-call table, the probe roles, the one setting read per call, the no-ceiling reason, and the corrected list of intended changes.
- The owner accepted both review points on 2026-12-16: no decline or hand-off after a switch-off during a run, and no ⏳ on a day with an unpriced model.
- The settings validator refuses an unpriced model and a missing ceiling. Those gate rules guard a hand-edited database.
- Rulings while building: ticket 01 made the summary's screening stop as gated on a refused check, so `main` never counted a try between landings. Ticket 02 deleted the answer's own ceiling test, since the meter's gate on the answer call is the same test. Ticket 03 gave the logged image read a `gated` result. Ticket 04 added the explicit-verdict crossing test.
- Seven probes repeat the gate of the metered call that comes next: `route`'s before the edit's second check, `answerMessage`'s before the earlier-post route, the owed-read loop, question screening, and the note keeper's `check` and `note` probes. No test can tell them apart from that call's refusal. They stay, so a loop stops before its next step and a gated run counts no work.

## Open Items

- 2026-12-16: On `route`'s edit path, a refused second check leaves the first check's screen, set on the text before the edit. A later check reads it as already checked. No reply posts. src/discordBot/core.js:479
