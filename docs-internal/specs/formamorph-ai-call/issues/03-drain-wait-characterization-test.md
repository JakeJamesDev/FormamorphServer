# 03: Drain-wait characterization test

Status: ready-for-human
Blocked by: None (can start immediately)
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: high
Model rationale: High by rule: it touches concurrency and test selection. A socket test for backpressure can pass without ever filling the socket, and no gate shows that miss.

## What to build

A test that proves what the proxy does today when the player's socket is full. It is the guard for ticket 04, so it lands against the handler as it is now.

See ruling R1 and "Slices" in the spec.

## Acceptance criteria

- [x] One new test file. No existing test file changed, and no source file changed. `tests/hostedAiDrain.test.js` is the only file in the commit; `git status` was clean apart from it after every mutation.
- [x] The test uses a real socket client that stops reading, so the server's write reports a full buffer. The test proves the buffer was full, not only that the reply arrived. A raw `http.request` client reads nothing; an observe-only spy waits for the proxy's `write` to return `false`; at the end of each pause the client holds fewer bytes than the reply and the row is still `open`. A 0.25 MB reply fails all four cases on that guard.
- [x] Case 1, slow reader: the client reads again, and the whole streamed reply arrives byte for byte, with the usage event before `[DONE]`. The usage row settles `ok`. "delivers the whole reply byte for byte once a slow reader reads again".
- [x] Case 2, idle clock: the client stays stopped for longer than the idle limit while the provider has already sent its chunks. The Call is not cut for `idle_limit`. "stops the idle clock …": 1.3 s pause on a 1 s limit; reply whole, row `ok`, failure null.
- [x] Case 3, longest gap: after a drain wait, the row's longest-gap value does not include the wait. "leaves the drain wait out of the longest gap": 0.6 s pause, `max_gap_ms` under 300.
- [x] Case 4, client leaves during the drain: the row settles `aborted`, and the account's parallel slot is free afterward. With `parallelLimit` 1, a second Call is `rate_limited` while the first holds the slot and is admitted after the row settles `aborted`.
- [x] Each case was broken once in the handler and its test failed: the idle timer left running during the drain, the gap clock not reset, and the drain wait not ended on close. The handler was restored after each. Each mutation turned only its own case red: case 2 lost its usage event, case 3 got `max_gap_ms` 601, case 4 stayed `open`.
- [x] The test's run time is reported. A wait in real time is as short as the idle limit setting allows. About 2.45 s of test time (3.2–3.5 s with setup); 2.0 s of it is deliberate waits. Only case 2 waits past the 1 s limit, the smallest whole-second value. All 15 hosted AI files: 409 tests in 17.4 s.

## Landed

**Not verified**

- The 2 MB reply was sized on Windows loopback, where buffers took up to about 0.75 MB before the wait held. Linux autotuning was not tried. If it absorbs more, the test fails loudly on the `open`-row guard rather than passing without a full buffer.

**For you**

- Nothing to judge as a player: the ticket adds a test only.
