# Spec: Metered Call

Status: ready-for-agent
Spec session: architecture review — Metered call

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
- Three rules decide whether a usage row names the player. The Bot core links when the message is still logged. The note keeper unlinks when `/forget-me` ran since the call started. The summary never links.
- The check and the image reads do not check the ceiling again themselves. Their callers do it, so some calls that cross the ceiling start the pause only on the next call. A comment in `route` guards one such order by hand.
- The ceiling, alert and price cases are tested only end to end, through the whole Bot core.

A maintainer who adds a model call must copy the five steps in the right order. A test of the ceiling must run the whole bot.

## Solution

A new meter module owns the five steps. Every Discord bot model call is a **Metered call**.

| Part | What it holds |
|---|---|
| 🧮 Meter | The spend gate, the model call, the failure log, the usage record with one link rule, the ceiling check after the call, and the alert. A read-only probe. |
| 🤖 Bot core, note keeper, saved answers, image reads | Prompts, schemas and output parsing. What to do with a refusal, a failure or an output. |
| ⏸️ Ceiling module | The day's pause and its alert, called only by the meter. `liftCeiling` stays for `/morphie resume`. |

Players see the same bot. Three edge cases change on purpose:

| Case | Today | After |
|---|---|---|
| A check or image read crosses the ceiling | The pause can start on the next call | The pause and the alert start on the call that crossed |
| The bot is switched off or paused during an answer | The answer call still runs on the config read at the start | The next metered call is refused |
| A note or summary whose subject was deleted or forgotten during the call | Each module has its own link rule | One rule: the row names the player only if the subject is still there and was not forgotten since the call started |

## User Stories

1. As a maintainer, I want every Discord bot model call to go through one module, so that a new call cannot forget a step.
2. As a maintainer, I want the spend gate defined once, so that the switch, pause, price and ceiling rules cannot drift between callers.
3. As a maintainer, I want the `mayRead` callback gone, so that the note keeper and the saved answers have one fewer dependency.
4. As a maintainer, I want `answerMessage` to stop building the gate by hand, so that its price rule and the meter's are one rule.
5. As a maintainer, I want the meter to look like the model adapter it wraps, so that a caller swaps `model.complete` for a metered call and keeps its prompt and parsing.
6. As a maintainer, I want the meter to name a role on each call, so that it knows which model, price and usage kind apply.
7. As a maintainer, I want the meter to name a subject on each call, so that it alone decides the usage link.
8. As a maintainer, I want a refused call to return a reason, so that a caller branches on it without a try/catch.
9. As a maintainer, I want a failed call to be logged by the meter with its role, so that five copies of the same log line go away.
10. As a maintainer, I want a failed call to return a failure, so that callers keep their own fallbacks, such as the summary's retry time.
11. As a maintainer, I want the meter to read the setting at each call, so that callers stop passing config just for the gate.
12. As a maintainer, I want a read-only probe that answers "may these roles call now?", so that a caller can stop before a step with side effects.
13. As a maintainer, I want the probe to cover "every role is priced", so that `answerMessage` claims no Limit slot it cannot use.
14. As a maintainer, I want the probe with no roles to answer "enabled, not paused, under the ceiling", so that the 👎 hand-off uses the same gate without a model call.
15. As a maintainer, I want only the meter to call `ceilingPaused`, so that the ceiling has one call site.
16. As a maintainer, I want the ceiling module kept as it is, so that its pause and alert logic and its tests stay.
17. As a maintainer, I want the usage kind mapped from the role inside the meter, so that image reads stay `check` and summaries stay `note` with no schema change.
18. As a maintainer, I want the image-read helper to take the meter in place of a model and a record callback, so that it has one dependency.
19. As a test author, I want to test the gate, the ceiling, the alert, the link rule and failures at the meter's interface, so that each case needs no Bot core.
20. As a test author, I want a fake model adapter and the scratch database to be enough for meter tests, so that setup stays small.
21. As a test author, I want one Bot core test per entry point that proves a gated bot gives no reply, so that the wiring stays covered.
22. As a reviewer, I want no test case dropped, only moved, so that coverage stays equal.
23. As the user, I want the alert to go out on the call that crossed the ceiling, so that I learn about the pause at once.
24. As the user, I want a pause I start during an answer to stop the next model call, so that the pause takes effect at once.
25. As the user, I want `/morphie resume` to work as before, so that I can lift a pause for the rest of the day.
26. As the user, I want a check that crosses the ceiling to post no decline and no answer, so that a paused day stays silent as today.
27. As the user, I want the daily ceiling counted from the same usage rows, so that reports and the weekly summary do not change.
28. As a player, I want the bot to answer my #help question as before, so that the refactor is invisible to me.
29. As a player who ran `/forget-me` during a call, I want the usage row to name nobody, so that my request holds for that call too.
30. As a player whose message was deleted during a call, I want the usage row to name nobody, so that a deleted message leaves no link.
31. As a player over my limit on a paused day, I want no ⏳, so that a paused bot stays fully silent, as today.
32. As a maintainer, I want the hourly loops (owed image reads, question screening, notes, summaries) to stop when the probe says no, so that a gated run leaves its work owed, as today.

## Implementation Decisions

### The module

- A new meter module beside the Bot core. The Bot core creates it once and gives it to the note keeper, the saved answers and the image-read helper.
- It wraps the existing model adapter. It gets the settings reader, the model adapter, the clock, the alert sender and the log at creation.
- Its interface has two entries: the call and the probe.

### The call

- It takes the same request as `model.complete`, plus a **role** and a **subject**.
- Roles: `check`, `answer`, `imageRead`, `note`, `summary`. Each role maps to a model of the setting and to a usage kind.

| Role | Model of the setting | Usage kind |
|---|---|---|
| `check` | `check` | `check` |
| `answer` | `answer` | `answer` |
| `imageRead` | `check` | `check` |
| `note` | `check` | `note` |
| `summary` | `check` | `note` |

- The meter picks the model id from the role. Callers stop passing it.
- The subject is one of: a message (its id and author), a player (with the time the work started), or none.
- The call returns one of three results:

| Result | When |
|---|---|
| Refused, with a reason | The gate said no. No model call, no usage row. |
| Failed | The model call threw. The meter logged it with the role. No usage row. |
| Done, with the model's result | Usage recorded, ceiling checked again |

- Refusal reasons: switched off, admin pause, unpriced, Bot ceiling pause. The implementer may name them. Each must name one rule.

### The gate

- The meter reads the setting fresh at each call.
- It refuses when the bot is switched off, the admin pause is on, the role's model has no price, or the Bot ceiling pause holds.

### The link rule

- A message subject names its player and message only if the message is still logged when the call ends.
- A player subject names the player only if no `/forget-me` ran since the work started and the player still has activity.
- No subject names nobody.

### After the call

- The meter records the usage row, then checks the ceiling. The call that reaches the ceiling starts the Bot ceiling pause and sends the alert once.

### The probe

- It takes a list of roles, possibly empty.
- It answers yes when the bot is enabled, not paused, under the ceiling, and every listed role's model is priced.
- It can start the Bot ceiling pause and send the alert, as `ceilingPaused` does today. It records nothing.

### Callers

| Caller | Change |
|---|---|
| The check | A metered call with role `check`. The caller keeps the verdict parsing. |
| The answer | A metered call with role `answer`. Keeps its tools and reply building. |
| Image reads (both paths) | The image-read helper takes the meter. Role `imageRead`. |
| The Player note | A metered call with role `note` and a player subject. Its own link rule goes. |
| The summary | A metered call with role `summary` and no subject. The core's record callback goes. |
| `answerMessage` | The probe with every model role, in place of the hand-built gate and the price test. The Limit slot stays as it is. |
| `route` | The probe in place of each `ceilingPaused` call. A check that crosses the ceiling still stops the route, so no decline and no answer post. |
| The 👎 hand-off | The probe with no roles. |
| Hourly loops | The probe in place of `mayRead`. A no leaves the rest owed, as today. |

### What stays

- The ceiling module and its pause rows. `liftCeiling` and `/morphie resume`.
- The Limit slot and its order in `answerMessage`.
- Bot admission and its order: a stay-out still starts no Bot ceiling pause.
- The `discord_usage` schema and its kinds.
- Prompts, schemas, output parsing and every log line about output.

### Suggested order

1. The meter with the call and the probe, and its tests. Nothing uses it yet.
2. The check, the answer and both image reads go through it. `route` and `answerMessage` use the probe.
3. The note keeper and the saved answers go through it. `mayRead` and the summary's record callback go.
4. Ceiling, alert and gate cases move from the Bot core tests to the meter tests.

## Testing Decisions

A good test asserts what a caller sees: the result of a call or the probe, usage rows, pause rows and alerts from the meter; replies and rows from the Bot core. It never asserts which inner step ran.

- **Two seams.** The meter's interface, and the existing Bot core seam (`createBotCore` and `perform`). The note keeper, the saved answers and the image-read helper stay tested through the Bot core.
- **Meter tests.** A fake model adapter and the scratch database. Rows for each refusal reason, a failure, a done call, each role's model and usage kind, each subject's link rule (still there, deleted during the call, forgotten during the call), the ceiling crossed by this call, a second crossing (one alert), and the probe with no roles, some roles and an unpriced role.
- **Existing tests prove equal behavior.** All `discordBot*` test files stay green at steps 1–3, apart from the three intended changes. A test that changes for another reason is a finding, and work stops until it is discussed.
- **Intended changes get Bot core tests.** A check that crosses the ceiling starts the pause on that call. A switch-off between the check and the answer stops the answer call. A note whose player ran `/forget-me` during the call names nobody.
- **Moving cases (step 4).** A Bot core ceiling, alert or price case is deleted only when a meter row covers the same rule and outcome, and every assertion in the case is that rule. Keep at least one Bot core test per entry point that proves a gated bot gives no reply: a message, a 👎, the note keeper, the summary and an owed image read.
- **Keep** the Bot core test that a check crossing the ceiling posts no decline. It proves `route` still asks the probe.
- **Mutation checks.** Remove the ceiling check after the call once, and the gate once, and the link rule once. Confirm that a meter test goes red each time. Remove the probe in `route` once and confirm that a Bot core test goes red.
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

- Decisions came from the 2026-12-16 grill: all five calls; the whole spend gate in the meter; one link rule; a ceiling check after every call; the interface mirrors `model.complete`; a read-only probe; the meter catches failures; usage kinds unchanged; setting read per call; the ceiling module kept for the meter only; ceiling cases move to meter tests; two test seams; `route` keeps stopping after a crossing through the probe.
- `MODEL_ROLES` in the setting config stays `answer` and `check`. The meter's roles are call roles, not setting roles.
