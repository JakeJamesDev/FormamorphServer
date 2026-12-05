# 04: Call module

Status: ready-for-agent
Blocked by: 01, 02, 03
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: high
Model rationale: High by rule: it touches concurrency. The stream loop's write pieces, the unawaited final writes and the idle timer around a drain wait must match exactly, and the money rows depend on the settle order.

## What to build

One module runs a **Call** from admission to settlement behind one entry point. The proxy handler holds only HTTP work: it reads the request, writes headers and bytes, waits for socket drain, sees the client leave, and counts Refusal totals.

See "The Call module's interface", "What moves" and "What must stay equal" in the spec. Those sections are the contract.

## Acceptance criteria

- [ ] The entry point takes the Call's facts, a reply with the *admitted* and *write* callbacks, and the provider adapter. It returns one of the five outcomes: Refusal, Whole, Streamed, Broken, Aborted.
- [ ] The entry point never rejects. An unexpected error before any write returns the Refusal `upstream_error`. After a write it returns Broken.
- [ ] The row is settled and the parallel slot is released before the entry point resolves.
- [ ] The admission order lives in the module: settings, Pause, parallel slot, per-minute count, body build, Reservation.
- [ ] Each Attempt has one state object. The second Attempt gets a new one, and no field is reset by hand.
- [ ] A second Attempt happens only while *write* has not run. A streamed first Attempt that failed for any cause gets one. A whole first Attempt gets one only for a thinking stop.
- [ ] While a promise from *write* is pending, the idle clock is stopped. When it resolves, the longest-gap clock starts from that moment.
- [ ] The controller's *write* promise resolves on drain or when the client leaves.
- [ ] The controller attaches the client-left listener no earlier than the *admitted* callback. Before that it uses only the response's status and JSON reply.
- [ ] The Whole outcome carries the raw bytes the provider sent.
- [ ] The controller's refusal reply is still the one writer of a Refusal total, and it still does not count `upstream_error`.
- [ ] The controller passes the provider adapter to the module as an argument.
- [ ] The module logs nothing that can hold player text.
- [ ] No test file changed. The ticket 03 test passes unchanged.
- [ ] A test that needed an edit to pass is reported as a finding to the spec session, and work stops until it is answered.
- [ ] The hosted AI test run time is reported before and after.
