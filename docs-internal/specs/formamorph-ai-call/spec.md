# Spec: Formamorph AI Call

Status: done
Spec session: formamorph-ai-call — spec
Status note: Closed on 2026-12-05. Tickets 01 to 07 landed, the last as 89f0955. Review: no blocking gap; one test helper and five comments fixed in 4a8648e; 2 gaps deferred to Open Items. Gates green on 2026-12-05: 4,655 tests in 65.7 s. Not deployed.

## Problem Statement

The Formamorph AI proxy is hard to change safely, and it bills real money.

- One proxy handler runs a whole **Call**: config, Pause, parallel slot, per-minute count, body build, Reservation, the Attempts, settlement and release.
- The handler keeps about twelve mutable values and resets eight of them by hand before a second Attempt.
- The order of the admission steps is a rule that only comments keep. For example, the Pause check must come before the slot.
- The provider has no seam. The handler calls the network directly, so every lifecycle test needs a real socket server as a fake upstream.
- Twelve test files each build their own fake upstream. The load tool builds one more.
- Two other modules import settings logic from the proxy controller. The dependency points the wrong way.

A maintainer who changes a retry rule or adds an admission rule must read the whole handler and prove the change through HTTP.

## Solution

A new **Call module** runs one Call from admission to settlement behind one entry point. The provider becomes an adapter at a seam.

| Part | What it holds |
|---|---|
| 🎛️ Controller | Reads the request. Writes headers and bytes. Waits for socket drain. Sees the client leave. Counts Refusal totals. |
| 📦 Call module | Admission order, Reservation, hold-back, thinking check, the second Attempt, idle limit, settlement, slot release. |
| 🔌 Provider adapter | One send to the provider. A real adapter and a scripted fake. |

Players, staff and the client see no change. Every reply byte, header, Refusal code, usage row and timing rule stays the same.

## User Stories

1. As a player, I want a Call to answer exactly as before, so that the refactor never reaches me.
2. As a player, I want a streamed reply to arrive byte for byte as the provider sent it, so that my client parses it as before.
3. As a player, I want the usage event before the `[DONE]` marker, so that my client still reads it.
4. As a player, I want the turn id header on every admitted Call, so that my later Calls continue the Turn.
5. As a player, I want the same Refusal code and status for each refusal, so that my client shows the same message.
6. As a player, I want a streamed Call to make a second Attempt when the first fails before any reply reached me, so that a provider hiccup stays invisible. A whole Call makes one only when the first Attempt thinks on a model with thinking off.
7. As a player, I want no second Attempt once part of a reply reached me, so that I never get two replies joined.
8. As a player on a slow connection, I want the idle limit to ignore the time my socket takes to drain, so that my Call is not cut.
9. As an admin, I want every usage row to hold the same values as before, so that spend reports stay comparable.
10. As an admin, I want a failed connection to still record `network`, so that provider trouble stays visible.
11. As an admin, I want a Pause to refuse a Call before it takes a slot, so that a paused day spends nothing.
12. As an admin, I want a Call that ends in any way to release its parallel slot, so that no account gets stuck.
13. As an admin, I want a client that leaves to settle its row as `aborted`, so that the Reservation does not stay open.
14. As an admin, I want Refusal totals counted exactly as before, so that the usage report does not shift.
15. As a maintainer, I want the admission order in one module, so that I change it in one place.
16. As a maintainer, I want the order enforced by structure, so that a comment is not the only guard.
17. As a maintainer, I want each Attempt to start from fresh state, so that a forgotten reset cannot leak the first Attempt's values.
18. As a maintainer, I want the controller to hold only HTTP work, so that I can read the lifecycle without socket code.
19. As a maintainer, I want settings logic out of the controller, so that a util never imports a controller.
20. As a maintainer, I want the Call module to never reject, so that the controller has no cleanup to remember.
21. As a maintainer, I want the module to know nothing of the network library's error messages, so that a library change touches one adapter.
22. As a test author, I want to run a Call without a socket, so that a lifecycle case is fast and exact.
23. As a test author, I want to script each Attempt's chunks, so that I can place a chunk split where I need it.
24. As a test author, I want to script a stall, a dropped body, a refused status and an unreachable provider, so that each failure has a one-line setup.
25. As a test author, I want to read what the fake received and whether each send was aborted, so that I can prove the first Attempt stopped.
26. As a test author, I want to reach the idle limit with fake timers, so that the test does not sleep.
27. As a test author, I want one shared fake upstream for the HTTP tests that remain, so that I do not copy a server into each file.
28. As a reviewer, I want the existing HTTP tests unchanged while the refactor lands, so that a green run proves nothing moved.
29. As a reviewer, I want **Call** and **Attempt** in the glossary, so that the code and the review use the same words.

## Implementation Decisions

Rulings from the discussion:

| # | Ruling |
|---|---|
| Q1 | One spec covers the Call lifecycle and the provider seam. The seam lands first. |
| Q2 | Pure refactor. No reply byte, header, Refusal code, usage row or timing rule changes. |
| Q3 | The Call module owns admission, Reservation, hold-back, thinking check, the second Attempt, idle limit, settlement and release. |
| Q4 | Raw bytes cross the provider seam. SSE parsing stays in the Call module. |
| Q5 | A later slice moves retry and lifecycle-order cases to the Call module's interface and deletes their HTTP versions. |
| Q6 | The controller passes the provider adapter to the Call module as an argument. There is no global setter. |
| Q7 | **Call** and **Attempt** are glossary terms. |
| Q9 | The Call module has one entry point, with a two-callback reply and a returned outcome. |
| Q10 | The controller's refusal reply stays the one writer of a Refusal total. |
| Q11 | The real adapter tags a failed connection and a dropped body as one network error. |
| Q12 | The last slice gives the remaining HTTP tests one shared fake upstream. |
| R1 | A characterization test for the socket drain wait lands before the Call module. It is the one test added during the refactor. |

### The Call module's interface

One entry point runs one Call. It takes three things:

- **The Call's facts**: account, Spend subject, Tier, turn id or none, prompt type, client version, the client's request body, and a signal that fires when the client leaves.
- **A reply** with two callbacks:
  - *admitted* gets the turn id. It runs once, before any write, and only for an admitted Call.
  - *write* gets text for the client. It returns a promise when the socket is full. The promise resolves when the socket drains or the client leaves. It never rejects.
- **The provider adapter**.

It returns one outcome:

| Outcome | Meaning | The controller then |
|---|---|---|
| Refusal | A Refusal code and its extra fields. Nothing was written. | Answers the refusal. Counts it, except `upstream_error`. |
| Whole | The whole reply as the raw bytes the provider sent, and the usage state, or none. | Sets the usage header and sends the body. |
| Streamed | Every byte went through *write*, with the usage event before `[DONE]`. | Ends the response. |
| Broken | Bytes were written, then the Call failed. | Ends with one SSE error event. |
| Aborted | The client left. | Does nothing. |

Rules a caller can rely on:

- The entry point never rejects. An unexpected error before any write returns the Refusal `upstream_error`. After a write it returns Broken.
- A Refusal after admission still follows the *admitted* callback, so the reply carries the turn id header.
- A second Attempt follows a streamed first Attempt that failed for any cause. It follows a whole first Attempt only for a thinking stop.
- The row is settled and the slot is released before it resolves.
- The row is settled before the usage state is read.
- A second Attempt happens only while *write* has not run. The module's own flag guards this, in place of the response's headers-sent state.
- While a promise from *write* is pending, the idle clock stops. When it resolves, the longest-gap clock starts again from that moment.
- After the client leaves, neither callback runs again.
- The outcome follows the settled row. A client that leaves after the last provider chunk, but before the tail writes, still settles `ok`. The module skips the tail writes and returns Streamed, and the controller ends the closed response as it does today.
- The controller keeps a narrow catch around its own HTTP work, because Express 4 does not catch a rejected async handler. Its answer is today's: one SSE error event if headers went out, otherwise the `upstream_error` refusal, not counted.

### The provider seam

- **In**: the upstream request body and an abort signal.
- **Out**: a status and the raw byte chunks of the reply.
- The real adapter owns the request headers. It reads the upstream URL and the key on each send, because a test changes the URL while the suite runs.
- The settings lookup still requires the URL, the key and the user secret. A Call module test sets all three, or the Call answers `service_paused`.
- The real adapter cancels the body of a non-success reply before it reports the status.
- The real adapter tags both network failures: the failed connection and the body dropped mid-read. The second can arrive while the chunks are read, not only at the send.
- Rulings for ticket 02:
  - The adapter is one function, not an object with a method. It takes the body as an object and serializes it.
  - It gives back a status and the chunks. The chunks are null for a non-success status, after the body is canceled. Success is 200 to 299.
  - The network tag is an error class that the adapter module exports. The scripted fake throws the same class.
  - The adapter tags exactly the two failures the handler matched before. An abort stays untagged, and the handler still checks the idle limit before the tag.
- The scripted fake takes one script per Attempt. The last script repeats. Scripts cover a stream of chunks, a whole reply, a refused status, a stall, a dropped body, an unreachable provider, and a held stream that the test feeds by hand.
- The fake records each send's body and whether its signal was aborted.

### What moves

- The active settings lookup and the prompt size count leave the controller for a util. The paid report and the Hosted state controller import them from there.
- The controller keeps exporting the settings lookup until the HTTP cases move, because the entitlement test imports it from the controller.
- The provider balance monitor keeps its current module. The adapter gets a module of its own.
- The entitlement middleware stays middleware. It sets the Spend subject and Tier before the Call module runs.
- Each Attempt gets one state object, made new for the second Attempt.
- Timers and the clock stay global. No clock is injected.

### What must stay equal

- Text reaches the client in the same pieces: one write per provider chunk after the hold-back ends.
- The stream's headers go out with the first write, or at the end of a stream that wrote nothing before its tail.
- The client-left listener attaches no earlier than the *admitted* callback. Before that, the controller uses only the response's status and JSON reply, because the entitlement test calls the handler with a response that has nothing else.
- Slot release stays in the same tick as today relative to the end of the response.

### Slices

| # | Slice | Proof |
|---|---|---|
| 1 | Move the settings lookup out of the controller | Existing suite green, untouched |
| 2 | Provider seam with the real adapter | Existing suite green, untouched |
| 3 | Characterization test for the socket drain wait, against today's handler | New test green before any handler change |
| 4 | Call module; the controller calls it | Existing suite and the slice 3 test green, untouched |
| 5 | Scripted fake and Call module tests; delete the HTTP cases they replace | New tests green; each deleted case names its replacement |
| 6 | One shared fake upstream for the remaining HTTP tests | Suite green |

The slices shipped as seven tickets. Slice 5 became tickets 05 and 06, and slice 6 became ticket 07.

The slice 3 test covers three cases over a real socket: a slow reader, the idle clock stopped during the drain, and a client that leaves during the drain.

## Testing Decisions

A good test here asserts what a caller can see: the outcome, the text written, the usage rows, the held slots, and what the provider received. It never asserts the module's inner state or call order between its own parts.

- **Slices 1, 2 and 4 change no test file.** The fourteen hosted AI test files are the proof of equal behavior. A test that needs an edit to pass is a finding, and work stops until it is discussed.
- **Slice 3 adds one test file and edits none.** No existing test covers the socket drain wait, so the test must exist before the handler changes.
- **Call module tests** call the entry point with the scripted fake and a recording reply. They use the scratch database, so usage rows are real rows.
- **The slice 3 test, rulings for ticket 03:**
  - It proves the full buffer two ways: the response's write returned false at least once, seen by a test-side spy, and the paused client held fewer bytes than the full reply.
  - The longest-gap case pauses for less than the idle limit. The idle clock and client-leaves cases pause for longer.
  - The free slot is proved by a second Call from the same account at a parallel limit of 1. It is refused while the first Call holds the slot and admitted after the first settles `aborted`.
  - The test owns its HTTP server and its fake upstream, and closes both.
- **Idle limit and turn limit cases** fake the timers. This is new: the existing tests fake only the date and wait for the idle limit in real time. Slice 5 proves the approach on one idle case first.
- **The HTTP tests that stay** prove what the Call module's interface cannot reach: the real adapter, socket backpressure through the slice 3 test, client disconnect, the body-dropped network failure, Refusal totals, and route wiring.
- **Rulings for ticket 05:**
  - A status, body or header that is a fixed map of the outcome moves as the outcome. A case stays an HTTP test only when the header, status or Refusal total is its subject.
  - The map stays pinned over HTTP. For each outcome and each Refusal code that a moved case asserted, at least one HTTP test still asserts its status and body. The landing notes name that test per outcome and code.
  - One second-Attempt case stays over HTTP from end to end: a streamed thinking stop, then a good reply.
  - Ticket 05 moves every case whose subject is whether a second Attempt runs or how both Attempts settle, whole replies included. Ticket 06 moves the single-Attempt cases.
  - Idle and turn limit cases fake the timers and the date per case and restore them after. The fake's stall script ends when its signal aborts.
- **Rulings for ticket 06:**
  - The spend tests are in scope. They move last. If they cannot move with full care in the same session, the ticket lands without them and says so.
  - A case stays an HTTP test when the entitlement middleware's result is part of its subject, such as a Grant's Spend subject. A module test that writes the Call's facts by hand does not prove that.
  - A moved case that proved no upstream error body reaches the player asserts that the recorded writes hold none of it.
  - A Refusal code with no HTTP test left keeps one original HTTP case, unchanged.
  - The entitlement test that calls the handler directly stays. It imports the settings lookup from the util, and the controller drops that export.
- **Rulings for ticket 07:**
  - The drain-wait test keeps its own server and its own fake upstream, untouched. It is the one exception to the shared helper.
  - The live tool and paid report tests use the helper for their stand-in provider. The load tool keeps its own.
  - The helper serves chat sends and takes an optional handler for other paths, such as the balance read.
  - In a converted test, every assertion line stays identical. Only the setup changes.
- **Cases that move in slice 5**: the second-Attempt rules, hold-back, the thinking check, settlement outcomes and admission order. The existing retry tests are the prior art and the source of the frame fixtures.
- **Network failure rows**: two existing cases assert `failure: 'network'`. They stay as HTTP tests against the real adapter.
- **Timing**: each slice reports the hosted AI test run time before and after. A slower run is a finding.
- Live checks against the real provider use only the live test script with the testing key.

## Out of Scope

- Any behavior change, and any defect fix found on the way. A defect gets named and waits for its own decision.
- A second provider or a second wire format.
- A caller other than the HTTP controller.
- A rule list for admission. The order stays plain code inside the Call module.
- Moving the Refusal total count into the Call module.
- The six other candidates of the architecture review: Listing edits, account references, the alert latch, Listing admission, Listing removal, and the job list.

## Open Items

The close review on 2026-12-05 deferred two gaps. Neither is reachable through the controller today.

- No test covers a client that leaves after the last provider chunk and before the tail writes. The code settles `ok`, skips the tail and returns Streamed, as ruled.
- "Never rejects" has two edges without a guard. A Call with no client-left signal rejects, because the listener attaches before the module's own error handling. A signal that has already fired when the Call starts is not seen, so both callbacks still run.

## Further Notes

- The load tool keeps its own fake upstream. It tests the proxy through real HTTP on purpose. The live test tool uses the real provider and has none.
- The drain-wait test sends a 2 MB reply, sized on Windows loopback. It was not run on Linux. If Linux buffers hold more, the test fails on its open-row guard; it cannot pass without a full buffer.
- The shared fake upstream cuts a dropped connection after 50 ms. The retry and paid cut-off cases used 30 ms before the helper.
- The module tests are split by subject: second Attempts, admission, hold-back, settlement and spend. They share one fixture file and one fakes file.
- The riskiest step is slice 4. The stream loop's write pieces, the unawaited final writes, and the place of the idle timer around a drain wait must match exactly.
- The glossary says a Refused-request count is kept 30 days, and the code keeps 28. This spec does not touch it.
