# 09: Proxy access log

Status: ready-for-human
Blocked by: 05
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: high
Model rationale: High by rule: it has a `For you:` line, and nothing in the repo can test it. A directive written from memory can log tokens or keep files past 30 days with no gate to show it.

## What to build

The proxy keeps an access log with the address of each request for 30 days, so a run can be linked to where it came from. This ticket writes the exact change and its checks into the internal server doc. The owner applies it on the server.

See "Proxy log" in the spec. The session changes nothing on the server. Apply only after the policy version from ticket 05 is live.

## Acceptance criteria

- [x] The server doc has a once-only section with the full `log` block for the Caddyfile, ready to paste. (Proxy access log (once) in `docs-internal/server.md`; the block parses with the server's `caddy adapt`.)
- [x] Each option in the block is confirmed against the current Caddy documentation for the Caddy version the server runs. The section names that version and the pages read. (v2.11.7 from `caddy version`; docs plus the v2.11.7 source and timberjack v1.4.8 read.)
- [x] The logged address is the real client's. The section says what sits in front of Caddy, if anything, and how the block makes Caddy log the client address and not a proxy's. It matches how the app reads the client address. (DNS and the `Via: 1.1 Caddy` reply show nothing in front; app trusts loopback only, `src/app.js:48`.)
- [x] The log holds only the fields the privacy policy names: the address, the time, the path without query values, the browser it named, and the status. Every other field is filtered out. (`request` and every other field in v2.11.7's `logRequest` deleted; the four unfilterable fixed fields named, per the spec ruling.)
- [x] The block keeps log files for 30 days and then removes them, with Caddy's own rotation. (`roll_at 00:00`, `roll_keep -1`, `roll_keep_for 672h`: 28 days so no line passes 30, per the spec ruling.)
- [x] The block keeps the `Authorization` value out of the log. (`request delete` drops every header.)
- [x] The block keeps query values out of the log. If the installed Caddy cannot drop every value, the block drops the query string, and the section says so. (Path from `{http.request.uri.path}`; the `query` filter needs named keys.)
- [x] The section gives the commands to validate the Caddyfile before the reload, and to reload Caddy. (Validate as `caddy`, then `systemctl reload caddy`.)
- [x] The section gives the manual check: one request appears with the requester's own address, not a proxy's, and a request with a token in its query shows no value. (PowerShell quoting checked in `powershell.exe`.)
- [x] The section says how to undo the change.
- [x] The At a glance table and the Backups section say that the log exists and that the backup does not copy it.
- [x] The Changing configuration table is still correct for the Caddyfile row. (Reload, plus the restart a log file option change needs.)

For you: apply the block on the server, run the validation and the manual check, and record the result in the deploy log.

## Landed

**Not verified**

- Every box is ticked from the docs, the v2.11.7 source and `caddy adapt`. No Caddy ran the block: nothing in the repo can, and the session changed nothing on the server. The manual check below is the proof.

**For you**

- Apply the block on the server, run the validation and the manual check, and record the result in the deploy log. (Proxy access log (once) in `docs-internal/server.md`.)
- Follow-up: Caddy's error log in the journal writes the full request, query included, when the proxy fails.
