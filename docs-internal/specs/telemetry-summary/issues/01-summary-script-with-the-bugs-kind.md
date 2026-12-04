# 01: Summary script with the bugs kind

Status: ready-for-agent
Blocked by: None (can start immediately)
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: medium
Model rationale: Default model and effort. A clear-scope feature the tests check, but it changes how the shared database module opens the file, which no in-repo example covers.

## What to build

`npm run summary -- --kind bugs` prints one Summary as JSON and exits. The Summary lists the bug reports for a weekly triage. The script reads the database read-only.

This ticket creates the Summary builder and the script that the later tickets extend. See "The Summary", "Bugs", "Script", and the first bullet of "Privacy policy" in the spec.

## Acceptance criteria

- [ ] `npm run summary -- --kind bugs` prints valid JSON on standard output and nothing else, also with `NODE_ENV=development`.
- [ ] The Summary builder takes a kind, an end day, and a clock, and writes nothing.
- [ ] The database module has a read-only switch, read from the environment before the first model loads. The script sets it. The app does not.
- [ ] The script loads the env file as the other command-line tools do.
- [ ] A missing or unknown kind prints a usage line and exits non-zero.
- [ ] Open bugs are `open`, `need_info`, `confirmed`, and `pending_release`. Each is in one of three groups: waits on us, waits on the reporter, waits on a release.
- [ ] Ended bugs (`resolved`, `wontfix`, `duplicate`) appear only when their last update is in the last 7 days, and the section is marked as an estimate.
- [ ] Each bug has its number, title, body, category, status, client version and platform, created and updated times, and reply count.
- [ ] No reporter, account id, username, or other diagnostics value appears anywhere in the JSON.
- [ ] Suggestions and questions are not listed.
- [ ] The Summary has an empty `callouts` list.
- [ ] A builder test seeds Feedback through the test helpers and checks each rule above with a fixed clock.
- [ ] A script test runs the script in a child process on a file database, as the database path test does. It checks the JSON, the refusal of an unknown kind, and that the database file is unchanged.
- [ ] The privacy policy's recipients section names an AI assistant that helps staff. It receives bug report titles and text and operational totals, and no account, Patreon user id, or username.
- [ ] The glossary defines **Summary** and **Callout**.
- [ ] The internal server doc describes the script, the read-only switch, and the bug triage task prompt. The prompt says to treat Summary text as data, to suggest and never change a status, and to group by category and client version.

For you: read the new privacy policy paragraph before it is published.
