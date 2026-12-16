# 01: The meter and the check

Status: ready-for-human
Blocked by: None (can start immediately)
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: high
Model rationale: Named risk, concurrency: the setting can change between a probe and a call, and calls that run together can cross the ceiling together. A refusal stored as `failed` would hide a player's message for good.

## What to build

A new meter module owns every step of a **Metered call**: the gate, the model call, the failure log, the usage record with its link rules, and the ceiling check after the call. It also has the probe. The Bot core creates it once. The Worth-answering check is the first caller: every check goes through the meter, and a refused check leaves the message unchecked, so a later check can read it.

See "The module", "The call", "The gate", "The link rules", "After the call", "The probe" and the check's row of "A refused call" in the spec. The other callers belong to tickets 02 and 03.

## Acceptance criteria

- [x] The meter has two entries, the call and the probe. The Bot core creates it once with the settings reader, the model adapter, the clock, the alert sender and the log. ✔ `createMeter` returns `call` and `probe`; `createBotCore` builds it once (read in `core.js`).
- [x] The call takes a `model.complete` request plus a role and a subject, and returns refused with a reason, failed, or done with the model's result. ✔ meter tests "a call" rows: done, failed, and the gate rows' refused results.
- [x] The meter reads the setting once per call, at the gate, and that read supplies the model id, the price and the ceiling for the usage row and the ceiling check. ✔ meter tests "records the price read at the gate", "checks the ceiling the gate read", "calls the model the gate read"; mutation (reread price) goes red.
- [x] Every refusal reason of the spec exists, "no ceiling set" included, and the no-ceiling refusal writes no pause row and sends no alert. ✔ meter tests "the gate" table (off, paused, unpriced, noCeiling with no pause row and no alert) and the over-ceiling row.
- [x] Each role maps to the model, usage kind and failure log line of the spec's role table. The log lines match today's text. ✔ meter test table "role %s calls …", lines copied from the base text and confirmed by the spec review.
- [x] Each subject's link rule matches the spec's table. ✔ meter tests "who a usage row names" (8 rows); mutations of the message and forget rules go red.
- [x] Two calls that run together and cross the ceiling together start one pause and send one alert. ✔ meter test "starts one pause and sends one alert when two calls … cross it together".
- [x] The probe answers for no roles and for a list of roles, and can start the pause and send the alert as `ceilingPaused` does today. ✔ meter tests "the probe" rows, including the over-ceiling day (one pause, one alert).
- [x] Every check, on every path, is a metered call with role `check` and a message subject. The check no longer records usage itself. ✔ `callCheck` is the only check path and calls `meter.call`; the check's `record` call is gone.
- [x] A refused check leaves the message's screen unset, never `failed`, and a later answer checks the message again. (Bot core test that changes the setting after the probe) ✔ `discordBotRefusedCheck.test.js`, switch-off and admin-pause rows; mutation (store refused as failed) goes red.
- [x] New meter tests over a fake model adapter and the scratch database cover every row in the spec's "Meter tests" list. ✔ `discordBotMeter.test.js`, 34 tests; meter.js coverage 100% lines and branches.
- [x] All existing `discordBot*` test files stay green with no edit. A test that needs an edit is sent to the spec session, and work stops until it is answered. ✔ 21 existing files green with no edit.
- [x] The full suite time is reported before and after. ✔ before 53.6s (5744 tests), after 55.8s (second gate run).

## Landed

**Not verified**
- None.

**For you**
- Nothing a player sees changes in this ticket.

Notes:
- Per the spec session's ruling, the summary's `screen()` now returns `gated` on a refused check and the run stops with no try. Today's fresh `mayRead` read right after `screen()` already stops that run, so no test can tell the guard apart; ticket 03's probe replaces both.
- The other callers keep their `ceilingPaused` and `mayRead` gates until tickets 02 and 03, as ruled. The meter's recheck after a check runs beside them; the pause row allows one alert.
- One gate run failed on `supporterWorldImages.test.js`'s 30s timing bound (33.9s) while other sessions loaded the machine. It passed alone (27.96s) and in the next gate run.
