# 01: The meter and the check

Status: ready-for-agent
Blocked by: None (can start immediately)
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: high
Model rationale: Named risk, concurrency: the setting can change between a probe and a call, and calls that run together can cross the ceiling together. A refusal stored as `failed` would hide a player's message for good.

## What to build

A new meter module owns every step of a **Metered call**: the gate, the model call, the failure log, the usage record with its link rules, and the ceiling check after the call. It also has the probe. The Bot core creates it once. The Worth-answering check is the first caller: every check goes through the meter, and a refused check leaves the message unchecked, so a later check can read it.

See "The module", "The call", "The gate", "The link rules", "After the call", "The probe" and the check's row of "A refused call" in the spec. The other callers belong to tickets 02 and 03.

## Acceptance criteria

- [ ] The meter has two entries, the call and the probe. The Bot core creates it once with the settings reader, the model adapter, the clock, the alert sender and the log.
- [ ] The call takes a `model.complete` request plus a role and a subject, and returns refused with a reason, failed, or done with the model's result.
- [ ] The meter reads the setting once per call, at the gate, and that read supplies the model id, the price and the ceiling for the usage row and the ceiling check.
- [ ] Every refusal reason of the spec exists, "no ceiling set" included, and the no-ceiling refusal writes no pause row and sends no alert.
- [ ] Each role maps to the model, usage kind and failure log line of the spec's role table. The log lines match today's text.
- [ ] Each subject's link rule matches the spec's table.
- [ ] Two calls that run together and cross the ceiling together start one pause and send one alert.
- [ ] The probe answers for no roles and for a list of roles, and can start the pause and send the alert as `ceilingPaused` does today.
- [ ] Every check, on every path, is a metered call with role `check` and a message subject. The check no longer records usage itself.
- [ ] A refused check leaves the message's screen unset, never `failed`, and a later answer checks the message again. (Bot core test that changes the setting after the probe)
- [ ] New meter tests over a fake model adapter and the scratch database cover every row in the spec's "Meter tests" list.
- [ ] All existing `discordBot*` test files stay green with no edit. A test that needs an edit is sent to the spec session, and work stops until it is answered.
- [ ] The full suite time is reported before and after.
