# 06: Move admission, hold-back and settlement cases

Status: ready-for-agent
Blocked by: 05
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: high
Model rationale: High by rule: it touches test selection across several files. A deleted case with a weaker replacement passes every gate.

## What to build

The remaining lifecycle cases run on the Call module's interface: admission order, hold-back, and the settlement of a single Attempt. Ticket 05 moved every second-Attempt case, whole replies included. A thin HTTP set stays.

See "Testing Decisions" in the spec. Ticket 05 built the fake and the recording reply.

## Acceptance criteria

- [ ] The admission-order cases run on the module: a Pause refuses before a slot is taken, the parallel limit, the per-minute limit, the turn cap, the budget and its grace.
- [ ] The hold-back cases run on the module: frames held until one has reply text or a tool call, an error event split across chunks, an unterminated last fragment, and the usage event before `[DONE]`.
- [ ] The settlement cases run on the module: `ok`, `error`, `aborted`, the stopped flag, the diagnostics values, and the Pause check after a settle.
- [ ] The idle limit and turn limit cases that moved use faked timers and no real wait.
- [ ] Each deleted HTTP case is listed in the landing notes beside the module test that replaced it.
- [ ] These stay as HTTP tests: route wiring, the entitlement middleware, body parse errors, headers and statuses, Refusal totals, the usage report, the Hosted state route, the drain-wait test, client disconnect, and the two `network` cases.
- [ ] The seven HTTP tests that ticket 05's landing notes name under "Outcome map still pinned over HTTP" stay HTTP tests, unchanged. For each further outcome or Refusal code a moved case asserted, the landing notes name the HTTP test that still pins its status and body.
- [ ] The proxy controller no longer exports the settings lookup, if no test imports it from there after the moves. Otherwise the export stays and the landing notes say why.
- [ ] One moved case per group was broken once in the module and its new test failed: admission order, hold-back, settlement.
- [ ] The hosted AI test run time is reported before and after, with the count of cases moved.
