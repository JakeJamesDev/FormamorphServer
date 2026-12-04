# 08: Refusal alert

Status: ready-for-agent
Blocked by: 07
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: high
Model rationale: High by rule: it has a `For you:` line, and it holds state in memory across requests. An alert that repeats or never arms again can pass a single-send test.

## What to build

Staff hear about a run while it happens. When one network gets more refused requests than the level in the window, admins get one urgent message and the staff address gets one mail. The alert is off until an admin sets the level.

See "Refusal alert", "Summary Callout" and "Daily report" in the spec.

## Acceptance criteria

- [ ] An admin-only setting holds the level: a count and a window in minutes. It is null by default.
- [ ] The validator refuses a count without a window, a window without a count, and a value outside its bounds. Null is accepted.
- [ ] While the setting is null, no alert is sent at any count.
- [ ] The alert reads its own window per network in memory. It does not read the daily rows.
- [ ] When a network passes the level, admins get one urgent message, and the staff address gets one mail when it is set.
- [ ] The message names the count and the window. It holds no address and no hash.
- [ ] A network that stays over the level sends one alert, not one per request.
- [ ] The alert arms again after that network stays under the level for one full window. A later run sends a new alert.
- [ ] A failed mail is logged. It is not repeated and it does not fail a request.
- [ ] No hash is written to the settings table for the alert state.
- [ ] The daily Summary lists the Callout `refused_requests_high`. Its value is the highest per-network total of the day, and its limit is the level's count.
- [ ] The Callout is raised when the value is more than the limit, and not when they are equal.
- [ ] While the level is null, the Callout is listed with a null value.
- [ ] One Callout is listed per day, never one per network.
- [ ] The daily health task prompt in the internal server doc has the rule: for a `refused_requests_high` Callout with a null value, print the day's `refusedRequests` in one line.
- [ ] The off state, the single send, the re-arm and the Callout comparison were each broken once and their tests failed.
- [ ] The glossary defines **Refusal alert**, and says it is not a **Burst**. The internal server doc has the setting's row under Changing configuration.

For you: one week after ticket 07 is deployed, read the `refusedRequests` figures and set the level.
For you: after this lands, tell the Telemetry Summary spec session, so it adds the Callout row and the prompt rule to its spec.
