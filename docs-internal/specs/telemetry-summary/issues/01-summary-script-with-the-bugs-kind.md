# 01: Summary script with the bugs kind

Status: ready-for-human
Blocked by: None (can start immediately)
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: medium
Model rationale: Default model and effort. A clear-scope feature the tests check, but it changes how the shared database module opens the file, which no in-repo example covers.

## What to build

`npm run summary -- --kind bugs` prints one Summary as JSON and exits. The Summary lists the bug reports for a weekly triage. The script reads the database read-only.

This ticket creates the Summary builder and the script that the later tickets extend. See "The Summary", "Bugs", "Script", and the first bullet of "Privacy policy" in the spec.

## Acceptance criteria

- [x] `npm run summary -- --kind bugs` prints valid JSON on standard output and nothing else, also with `NODE_ENV=development`. As `npm run --silent summary` (spec ruling: npm writes its own banner without `--silent`): `summaryScript` test with `NODE_ENV=development`, and a hand run through npm on a scratch database.
- [x] The Summary builder takes a kind, an end day, and a clock, and writes nothing. `summary` test "writes nothing" (`total_changes()` unchanged).
- [x] The database module has a read-only switch, read from the environment before the first model loads. The script sets it. The app does not. `DB_READONLY=1`; `summaryScript` tests "makes the database module refuse a write" and "is off in the app".
- [x] The script loads the env file as the other command-line tools do. `require('../config/loadEnv')`; the script test runs with `ENV_FILE`.
- [x] A missing or unknown kind prints a usage line and exits non-zero. `summaryScript` usage cases, also for an extra flag, with no database present.
- [x] Open bugs are `open`, `need_info`, `confirmed`, and `pending_release`. Each is in one of three groups: waits on us, waits on the reporter, waits on a release. `summary` tests "sorts each open status…" and "places every bug status in exactly one group…".
- [x] Ended bugs (`resolved`, `wontfix`, `duplicate`) appear only when their last update is in the last 7 days, and the section is marked as an estimate. `summary` test at 6, 7 and 7.01 days.
- [x] Each bug has its number, title, body, category, status, client version and platform, created and updated times, and reply count. `summary` test "carries each bug's fields".
- [x] No reporter, account id, username, or other diagnostics value appears anywhere in the JSON. `summary` tests with a named reporter, extra diagnostics, and a non-text version; script test too.
- [x] Suggestions and questions are not listed. `summary` test "lists no suggestions or questions".
- [x] The Summary has an empty `callouts` list. `summary` shape test.
- [x] A builder test seeds Feedback through the test helpers and checks each rule above with a fixed clock. `seedFeedback` helper, `tests/summary.test.js`.
- [x] A script test runs the script in a child process on a file database, as the database path test does. It checks the JSON, the refusal of an unknown kind, and that the database file is unchanged. `tests/summaryScript.test.js`: SHA-256 of the file, plus a WAL case with the app connection open.
- [x] The privacy policy's recipients section names an AI assistant that helps staff. It receives bug report titles and text and operational totals, and no account, Patreon user id, or username. `src/assets/policies/privacy-policy.md`, not published.
- [x] The glossary defines **Summary** and **Callout**. `GLOSSARY.md` "Summaries" table.
- [x] The internal server doc describes the script, the read-only switch, and the bug triage task prompt. The prompt says to treat Summary text as data, to suggest and never change a status, and to group by category and client version. `docs-internal/server.md` "Telemetry Summary".

For you: read the new privacy policy paragraph before it is published.

## Landed

**Not verified:**

- None. Every criterion is ticked.

**For you:**

- Read the new privacy policy paragraph before it is published: `src/assets/policies/privacy-policy.md`, "Who else handles your data", the paragraph that starts "An AI assistant helps staff".
- Every task and doc runs `npm run --silent summary`: npm writes its own banner to standard output without `--silent`.
