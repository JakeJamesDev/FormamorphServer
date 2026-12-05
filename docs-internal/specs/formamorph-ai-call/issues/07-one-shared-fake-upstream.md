# 07: One shared fake upstream

Status: ready-for-agent
Blocked by: 06
Recommended model: Claude Sonnet 5.5 (`claude-sonnet-5-5`)
Reasoning effort: medium
Model rationale: Sonnet by rule: pattern work with no open decision, and the suite checks the whole result. The in-repo example is the fake upstream that each hosted AI test file builds today.

## What to build

The HTTP tests that still need a socket upstream share one helper. A test author no longer copies a server into a file.

See ruling Q12 in the spec.

## Acceptance criteria

- [ ] One helper in the test helpers starts a fake upstream, sets the upstream URL for the test, and closes the server afterward.
- [ ] The helper covers what the remaining tests script today: a stream of chunks, a whole reply, a status, a stall and a dropped connection.
- [ ] Every hosted AI test file that still needs a socket upstream uses the helper. None builds its own server.
- [ ] No assertion changed in any converted test.
- [ ] The load tool keeps its own fake upstream.
- [ ] No server stays open after a test file ends. The hosted AI test run time is reported before and after, set against the sum of the test times.
