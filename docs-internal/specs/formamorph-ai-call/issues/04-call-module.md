# 04: Call module

Status: ready-for-human
Blocked by: 01, 02, 03
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: high
Model rationale: High by rule: it touches concurrency. The stream loop's write pieces, the unawaited final writes and the idle timer around a drain wait must match exactly, and the money rows depend on the settle order.

## What to build

One module runs a **Call** from admission to settlement behind one entry point. The proxy handler holds only HTTP work: it reads the request, writes headers and bytes, waits for socket drain, sees the client leave, and counts Refusal totals.

See "The Call module's interface", "What moves" and "What must stay equal" in the spec. Those sections are the contract.

## Acceptance criteria

- [x] The entry point takes the Call's facts, a reply with the *admitted* and *write* callbacks, and the provider adapter. It returns one of the five outcomes: Refusal, Whole, Streamed, Broken, Aborted. `runCall(facts, reply, provider)` in `src/utils/hostedCall.js`; the controller switches on `outcome.kind` over the five kinds.
- [x] The entry point never rejects. An unexpected error before any write returns the Refusal `upstream_error`. After a write it returns Broken. The outer `catch` returns Aborted, Broken (`wrote`) or Refusal `upstream_error`; the spec review traced each path against the old handler.
- [x] The row is settled and the parallel slot is released before the entry point resolves. Both run in `runCall`'s `finally`. Ticket 03's "client leaves during the drain" case proves the slot is free after `aborted`.
- [x] The admission order lives in the module: settings, Pause, parallel slot, per-minute count, body build, Reservation. Plain code at the top of `runCall`, in that order; the paused-before-slot tests stay green.
- [x] Each Attempt has one state object. The second Attempt gets a new one, and no field is reset by hand. `newAttempt(rowId, started)`; the retry replaces `attempt` and the hand reset block is gone. The retry suite is green unchanged.
- [x] A second Attempt happens only while *write* has not run. A streamed first Attempt that failed for any cause gets one. A whole first Attempt gets one only for a thinking stop. Same condition as before, with the module's `wrote` flag in place of `res.headersSent`. `hostedAiRetry.test.js` is green unchanged.
- [x] While a promise from *write* is pending, the idle clock is stopped. When it resolves, the longest-gap clock starts from that moment. Ticket 03's idle-clock and longest-gap cases are green unchanged.
- [x] The controller's *write* promise resolves on drain or when the client leaves. `drained(res)` resolves on `drain` or `close`. Ticket 03's leave-during-drain case is green.
- [x] The controller attaches the client-left listener no earlier than the *admitted* callback. Before that it uses only the response's status and JSON reply. `res.on('close')` is inside `reply.admitted`. The entitlement test's status/JSON-only response is green.
- [x] The Whole outcome carries the raw bytes the provider sent. `wholeReply(raw, ...)` returns the concatenated provider bytes; the controller sends them unchanged.
- [x] The controller's refusal reply is still the one writer of a Refusal total, and it still does not count `upstream_error`. `refuse` is the only `HostedRefusal.record` caller and skips `upstream_error`; `hostedAiRefusals.test.js` is green.
- [x] The controller passes the provider adapter to the module as an argument. `runCall(..., reply, fetchProvider)`.
- [x] The module logs nothing that can hold player text. Only the three moved `console.error` calls for database and usage-state errors; no body is logged.
- [x] No test file changed. The ticket 03 test passes unchanged. `git diff c8bc32c --stat` lists only the two source files and this ticket; all 409 hosted AI tests and the full `npm test` gate pass.
- [x] A test that needed an edit to pass is reported as a finding to the spec session, and work stops until it is answered. No test needed an edit, so there was nothing to report.
- [x] The hosted AI test run time is reported before and after. Base 13.86s, after 14.01s (409 tests, 15 files, same machine, back to back). An earlier 37.1s baseline ran under machine load and is not comparable.

## Landed

**Not verified**

- Nothing left unticked. The controller reads the request facts inside the same catch as the dispatch, so a throw there still answers `upstream_error`, as before.

**For you**

- Nothing to judge as a player: a pure refactor, with no reply change.
