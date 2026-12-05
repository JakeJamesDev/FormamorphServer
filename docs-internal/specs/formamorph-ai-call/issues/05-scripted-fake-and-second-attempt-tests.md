# 05: Scripted fake and second-Attempt tests

Status: ready-for-agent
Blocked by: 04
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: high
Model rationale: High by rule: it touches test selection. It deletes HTTP cases, and a replacement that asserts less than the case it replaced passes every gate.

## What to build

A test author runs a Call with no socket. The scripted fake provider and a recording reply exist, fake timers are proved on one idle case, and the second-Attempt cases run on the Call module's interface.

See "The provider seam" and "Testing Decisions" in the spec.

## Acceptance criteria

- [ ] The scripted fake takes one script per Attempt, and the last script repeats. Scripts cover: a stream of chunks, a whole reply, a refused status, a stall, a dropped body, an unreachable provider, and a held stream that the test feeds by hand.
- [ ] The fake records each send's body and whether its signal was aborted.
- [ ] A recording reply collects the *admitted* turn id and every *write*, and can return a pending promise to act as a full socket.
- [ ] The fake and the recording reply live with the test helpers, not in the source tree.
- [ ] Module tests use the scratch database and assert on real usage rows and on held slots.
- [ ] Module tests set the upstream URL, the key and the user secret.
- [ ] One idle limit case runs with faked timers and no real wait. It lands first. If faked timers cannot drive it, that is reported to the spec session before more cases move.
- [ ] Every second-Attempt case of the retry test file runs on the module's interface, with the same assertions on reply text, usage rows and what the provider received.
- [ ] Each deleted HTTP case is listed in the landing notes beside the module test that replaced it.
- [ ] These stay as HTTP tests: the two `network` failure cases, client disconnect, and any case that asserts a header, a status or a Refusal total.
- [ ] Three moved cases were each broken once in the module and their new tests failed: the second Attempt after a write, the thinking stop, and the settle of a stopped Attempt.
- [ ] The run time of the retry tests is reported before and after.
