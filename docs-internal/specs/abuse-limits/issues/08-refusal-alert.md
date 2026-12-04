# 08: Refusal alert

Status: ready-for-human
Blocked by: 07
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: high
Model rationale: High by rule: it has a `For you:` line, and it holds state in memory across requests. An alert that repeats or never arms again can pass a single-send test.

## What to build

Staff hear about a run while it happens. When one network gets more refused requests than the level in the window, admins get one urgent message and the staff address gets one mail. The alert is off until an admin sets the level.

See "Refusal alert", "Summary Callout" and "Daily report" in the spec.

## Acceptance criteria

- [x] An admin-only setting holds the level: a count and a window in minutes. It is null by default. (`refusal_alert_level`; tests/refusalAlert.test.js "is null by default", "is written by an admin only")
- [x] The validator refuses a count without a window, a window without a count, and a value outside its bounds. Null is accepted. (tests/refusalAlert.test.js "accepts null, and refuses a half level…")
- [x] While the setting is null, no alert is sent at any count. (tests/refusalAlert.test.js "sends nothing at any count while the level is null")
- [x] The alert reads its own window per network in memory. It does not read the daily rows. (`src/utils/refusalAlert.js` reads only `Setting.get`; by reading)
- [x] When a network passes the level, admins get one urgent message, and the staff address gets one mail when it is set. (tests/refusalAlert.test.js "sends one urgent message and one mail…", "sends no mail when no staff address is set…")
- [x] The message names the count and the window. It holds no address and no hash. (tests/refusalAlert.test.js, same test, exact body and not-contain checks)
- [x] A network that stays over the level sends one alert, not one per request. (tests/refusalAlert.test.js "sends one alert for a network that stays over the level…")
- [x] The alert arms again after that network stays under the level for one full window. A later run sends a new alert. (tests/refusalAlert.test.js both "arms again…" tests and "keeps an alerted network until it would arm again…")
- [x] A failed mail is logged. It is not repeated and it does not fail a request. (tests/refusalAlert.test.js "logs a failed mail once…")
- [x] No hash is written to the settings table for the alert state. (tests/refusalAlert.test.js "stores no hash in the settings table…")
- [x] The daily Summary lists the Callout `refused_requests_high`. Its value is the highest per-network total of the day, and its limit is the level's count. (tests/summaryRefusedRequests.test.js "the refused_requests_high Callout")
- [x] The Callout is raised when the value is more than the limit, and not when they are equal. (tests/summaryRefusedRequests.test.js "…not when under or equal")
- [x] While the level is null, the Callout is listed with a null value. (tests/summaryRefusedRequests.test.js "is listed with a null value…"; tests/summaryDaily.test.js)
- [x] One Callout is listed per day, never one per network. (tests/summaryRefusedRequests.test.js "is one Callout for the day…")
- [x] The daily health task prompt in the internal server doc has the rule: for a `refused_requests_high` Callout with a null value, print the day's `refusedRequests` in one line. (docs-internal/server.md, Daily health task prompt step 2; Callout row added too)
- [x] The off state, the single send, the re-arm and the Callout comparison were each broken once and their tests failed. (7 mutations, each red in the named test and restored: off, single send, re-arm removed, re-arm from last request, sweep ignores arming, Callout at equal, no sweep)
- [x] The glossary defines **Refusal alert**, and says it is not a **Burst**. The internal server doc has the setting's row under Changing configuration. (GLOSSARY.md Moderation; docs-internal/server.md)

For you: one week after ticket 07 is deployed, read the `refusedRequests` figures and set the level.
For you: after this lands, tell the Telemetry Summary spec session, so it adds the Callout row and the prompt rule to its spec.

## Landed

**Not verified**

- None. Every criterion is ticked.

**For you**

- One week after ticket 07 is deployed, read the `refusedRequests` figures and set the level.
- After this lands, tell the Telemetry Summary spec session, so it adds the Callout row and the prompt rule to its spec. That session was not reachable on 2026-12-04; the owner decides who updates that spec.
- Known limits, by design: one settings read per refused request, and up to count + 1 times held per network seen in the last window.
