# 03: Drain-wait characterization test

Status: ready-for-agent
Blocked by: None (can start immediately)
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: high
Model rationale: High by rule: it touches concurrency and test selection. A socket test for backpressure can pass without ever filling the socket, and no gate shows that miss.

## What to build

A test that proves what the proxy does today when the player's socket is full. It is the guard for ticket 04, so it lands against the handler as it is now.

See ruling R1 and "Slices" in the spec.

## Acceptance criteria

- [ ] One new test file. No existing test file changed, and no source file changed.
- [ ] The test uses a real socket client that stops reading, so the server's write reports a full buffer. The test proves the buffer was full, not only that the reply arrived.
- [ ] Case 1, slow reader: the client reads again, and the whole streamed reply arrives byte for byte, with the usage event before `[DONE]`. The usage row settles `ok`.
- [ ] Case 2, idle clock: the client stays stopped for longer than the idle limit while the provider has already sent its chunks. The Call is not cut for `idle_limit`.
- [ ] Case 3, longest gap: after a drain wait, the row's longest-gap value does not include the wait.
- [ ] Case 4, client leaves during the drain: the row settles `aborted`, and the account's parallel slot is free afterward.
- [ ] Each case was broken once in the handler and its test failed: the idle timer left running during the drain, the gap clock not reset, and the drain wait not ended on close. The handler was restored after each.
- [ ] The test's run time is reported. A wait in real time is as short as the idle limit setting allows.
