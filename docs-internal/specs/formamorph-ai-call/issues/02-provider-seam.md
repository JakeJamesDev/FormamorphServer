# 02: Provider seam with the real adapter

Status: ready-for-agent
Blocked by: 01
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: medium
Model rationale: Medium by rule: a clear-scope change that the tests check. Two existing retry cases assert the `network` failure row, and one swaps the upstream URL while the suite runs, so a wrong error tag or a cached URL fails the suite.

## What to build

The proxy sends each Attempt through a provider adapter. The handler no longer calls the network itself. Players and usage rows see no change.

See "The provider seam" in the spec. Only the real adapter lands here. The scripted fake is ticket 05.

## Acceptance criteria

- [ ] The adapter takes the upstream request body and an abort signal. It gives back a status and the raw byte chunks of the reply.
- [ ] The adapter owns the request headers. It reads the upstream URL and the key on each send.
- [ ] The adapter cancels the body of a non-success reply before it reports the status.
- [ ] The adapter tags a failed connection and a body dropped during the read as one network error. The handler reads the tag, and no longer matches the network library's error messages.
- [ ] A usage row for a failed connection and for a dropped body still records `network`.
- [ ] The adapter has a module of its own. The provider balance monitor keeps its module.
- [ ] The handler receives the adapter from its own module scope for now. Ticket 04 passes it as an argument.
- [ ] No test file changed.
- [ ] The hosted AI test run time is reported before and after.
