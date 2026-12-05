# 06: Move admission, hold-back and settlement cases

Status: ready-for-human
Blocked by: 05
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: high
Model rationale: High by rule: it touches test selection across several files. A deleted case with a weaker replacement passes every gate.

## What to build

The remaining lifecycle cases run on the Call module's interface: admission order, hold-back, and the settlement of a single Attempt. Ticket 05 moved every second-Attempt case, whole replies included. A thin HTTP set stays.

See "Testing Decisions" in the spec. Ticket 05 built the fake and the recording reply.

## Acceptance criteria

- [x] The admission-order cases run on the module: a Pause refuses before a slot is taken, the parallel limit, the per-minute limit, the turn cap, the budget and its grace. `tests/hostedCallAdmission.test.js` (26 cases) and `tests/hostedCallSpend.test.js` (25 cases, grace and Pause). "answers a Pause before the parallel limit" is new: no HTTP case covered the parallel slot under a Pause.
- [x] The hold-back cases run on the module: frames held until one has reply text or a tool call, an error event split across chunks, an unterminated last fragment, and the usage event before `[DONE]`. `tests/hostedCallHoldBack.test.js`, 7 cases. The hold case now waits until the module has read the first chunk, not 100 ms.
- [x] The settlement cases run on the module: `ok`, `error`, `aborted`, the stopped flag, the diagnostics values, and the Pause check after a settle. `tests/hostedCallSettlement.test.js` (21 cases); the Pause after a settle is in the admission file ("refuses the next turn Call when its own settled cost started the Pause", "pauses when a settled cost reaches the ceiling").
- [x] The idle limit and turn limit cases that moved use faked timers and no real wait. The three idle cases use `vi.useFakeTimers()` and `advanceTimersByTimeAsync`; their HTTP versions took up to 10 s each. Turn limit cases set the faked date only.
- [x] Each deleted HTTP case is listed in the landing notes beside the module test that replaced it. See "Moved cases".
- [x] These stay as HTTP tests: route wiring, the entitlement middleware, body parse errors, headers and statuses, Refusal totals, the usage report, the Hosted state route, the drain-wait test, client disconnect, and the two `network` cases. Untouched: `hostedAiRefusals`, `hostedAiUsageReport`, `hostedAiDrain`, `hostedAiBreakdown`, the Entitlement cases (one import line changed), Proxy admission/body/logging/disconnect, State routes and the usage header, Retry `network`, disconnect and client-left cases.
- [x] The seven HTTP tests that ticket 05's landing notes name under "Outcome map still pinned over HTTP" stay HTTP tests, unchanged. For each further outcome or Refusal code a moved case asserted, the landing notes name the HTTP test that still pins its status and body. The diff adds no line to a kept case. See "Pins".
- [x] The proxy controller no longer exports the settings lookup, if no test imports it from there after the moves. Otherwise the export stays and the landing notes say why. Export and its import dropped; `hostedAiEntitlement.test.js` imports `activeConfig` from `src/utils/hostedConfig`.
- [x] One moved case per group was broken once in the module and its new test failed: admission order, hold-back, settlement. Pause check after both rate limits: 2 red; Pause check after the slot only: 1 red (the new parallel case). Any frame ends the hold: 1 red. A left client settles `error`: 2 red. Source restored each time.
- [x] The hosted AI test run time is reported before and after, with the count of cases moved. Before: 16 files, 410 tests, 12.02 s (tests 61.68 s summed). After: 20 files, 411 tests, 7.35 s and 11.54 s on two runs (36.01 s and 53.79 s summed; the machine was shared). 71 HTTP cases moved, 71 module cases replace them, plus 1 new.

## Landed

**Moved cases** (HTTP file → module file)

| HTTP case | Module test |
|---|---|
| Limits: releases the slot when a call closes / the upstream fails / the client aborts / the call is refused (4) | Admission: releases the slot when a Call closes / the provider fails / the client leaves / the Call is refused |
| Limits: refuses past the limit until a minute has passed, per account | Admission: same |
| Limits: releases the parallel slot when the minute refuses the call | Admission: same |
| Limits: counts a call refused later, at the window | Admission: same |
| Limits: refuses every call while unset, as an unconfigured proxy | Admission: same |
| Limits: answers a pause before the rate limits … | Admission: answers a Pause before the rate limits … |
| Limits: answers a paused continuation before the rate limits … | Admission: same (`liftPause` in place of the lift route) |
| Limits: refuses the next turn call when its own settled cost started the pause | Admission: same |
| Limits: admits first calls while the day is under the ceiling | Admission: same |
| Limits: pauses on the first-call reservation that would reach the ceiling … | Admission: same |
| Limits: pauses when a settled cost reaches the ceiling, with no new turn | Admission: same (`pauseState` in place of the pause route) |
| Metering: records an open row with the worst case … | Admission: same |
| Metering: admits parallel first calls only while the reservations … | Admission: same |
| Metering: lets a started turn finish past the budget … | Admission: same |
| Metering: refuses a call past the turn call cap | Admission: same |
| Metering: refuses a turn id it never issued, or one issued to another subject | Admission: same |
| Metering: refuses a first call until the Monday reset (3 rows) | Admission: same (3 rows, `resetAt` in the outcome's extra) |
| Metering: lets a turn admitted before the reset finish after it … | Admission: same |
| Metering: admits a first call one micro-dollar under the budget | Admission: same |
| Metering: counts tool schemas into the estimate | Admission: same |
| Metering: settlement (11 cases, usage block to idle limit) | Settlement: the settled cost, same 11 (the idle case on faked timers) |
| Retry: sends nothing until the first frame with reply text … | HoldBack: writes nothing until the first frame with reply text … |
| Retry: ends the hold on a tool call | HoldBack: same |
| Retry: forwards a reply that arrives as an unterminated last fragment | HoldBack: same |
| Retry: diagnostics, first token to a stream with nothing to forward (6) | Settlement: diagnostics, same 6 |
| Proxy: passes events split across chunks through unchanged | HoldBack: same |
| Proxy: replaces an upstream error inside a 200 reply … | HoldBack: replaces a provider error inside a 200 reply … (writes hold no error text) |
| Proxy: aborts an upstream that is silent past the idle limit … | Settlement: aborts a provider that is silent past the idle limit … (faked timers) |
| Proxy: lets a slow upstream finish while each gap stays under the idle limit | Settlement: lets a slow provider finish … (faked timers) |
| State: streams a usage event after the settle and before [DONE] | HoldBack: is written after the settle and before [DONE] |
| State: counts the call it reports | HoldBack: counts the Call it reports, on a whole reply |
| Telemetry: keeps the capped max_tokens and the reservation admission held … | Settlement: same |
| Telemetry: gives a retry the capped max_tokens and client version … | Settlement: gives a second Attempt … |
| Spend: every case but the two below (20 cases, 25 rows) | Spend module file: same names, `pauseState` in place of the pause route |

**Kept over HTTP on purpose**

- Metering "applies a tier change at once against the same sum": the entitlement middleware's tier is its subject.
- Metering "refuses only past the window plus the margin": the only HTTP pin of `window_exceeded` and its `window` field.
- Spend "refuses a continuation past the level with its resetAt": the only HTTP pin of the `budget_exhausted` body with `resetAt`.
- Spend "admits continuations and first calls again": it drives the admin lift route.
- Limits "pauses once the day … a started turn is refused too": it asserts 503 for both.

**Pins** (ticket 05's seven unchanged, plus)

- `service_paused`, `rate_limited`, `invalid_request` → status and body: `hostedAiRefusals.test.js` "counts each refusal family under its code and answers it unchanged".
- `budget_exhausted` → status and body: the same Refusals test; with `resetAt`: Spend "refuses a continuation past the level with its resetAt".
- `window_exceeded` → 413 and its body: Metering "refuses only past the window plus the margin".
- Aborted → no answer: `hostedAiProxy.test.js` "aborts the upstream call when the client disconnects".

**Also changed**

- `tests/hostedCallSuite.js` holds the fixtures every module file shares; `hostedCall.test.js` imports them.
- A script of the scripted provider also gets the sent body, so the Spend fake can answer with `max_tokens`.

**Not verified**

- Nothing left unticked.

**For you**

- Nothing to judge by eye: this ticket changes tests only.
