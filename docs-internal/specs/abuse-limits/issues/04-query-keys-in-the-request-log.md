# 04: Query keys in the request log

Status: ready-for-human
Blocked by: None (can start immediately)
Recommended model: Claude Sonnet 5.5 (`claude-sonnet-5-5`)
Reasoning effort: medium
Model rationale: Medium ticket with a named in-repo example: the request log module and its own test file. It touches a few files and the tests check the whole line.

## What to build

The request log keeps the query keys of a URL and drops every value. A session token or a callback code in a URL is never stored.

See "Request log" in the spec.

## Acceptance criteria

- [x] A logged URL keeps its path and its query keys, with every value removed: `?token=&page=`. Test `drops every value and keeps each key`; keys over 32 characters are dropped, per the spec ruling (test `keeps a 32-character key…`).
- [x] A URL with no query string logs as before. Tests of the thumbnail, avatar, and events lines.
- [x] A key that repeats, and a key with no `=`, each log without a value and without an error. A key with no `=` is dropped, per the spec ruling. Tests `logs a repeated key each time`, `drops a segment with no =`, `logs a bare token as an empty query`.
- [x] The rule holds for both classes: the journal line and the routine day file. Each rule case asserts both.
- [x] A routine request is still classed by its path. Each rule case sends `/api/events/active` with a query and finds it in the day file.
- [x] The existing request-log tests that assert query values assert keys only. The events poll and route tests.
- [x] The rule was broken once and its test failed. Values kept: 9 red. Bare segments kept as keys: 3 red.
- [x] The internal server doc's Request log section says what a logged URL holds. Two bullets, read in the diff.

## Landed

**Not verified**

- Nothing.

**For you**

- Nothing.
