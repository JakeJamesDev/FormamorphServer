# 04: Query keys in the request log

Status: ready-for-agent
Blocked by: None (can start immediately)
Recommended model: Claude Sonnet 5.5 (`claude-sonnet-5-5`)
Reasoning effort: medium
Model rationale: Medium ticket with a named in-repo example: the request log module and its own test file. It touches a few files and the tests check the whole line.

## What to build

The request log keeps the query keys of a URL and drops every value. A session token or a callback code in a URL is never stored.

See "Request log" in the spec.

## Acceptance criteria

- [ ] A logged URL keeps its path and its query keys, with every value removed: `?token=&page=`.
- [ ] A URL with no query string logs as before.
- [ ] A key that repeats, and a key with no `=`, each log without a value and without an error.
- [ ] The rule holds for both classes: the journal line and the routine day file.
- [ ] A routine request is still classed by its path.
- [ ] The existing request-log tests that assert query values assert keys only.
- [ ] The rule was broken once and its test failed.
- [ ] The internal server doc's Request log section says what a logged URL holds.
