# 09: Proxy access log

Status: ready-for-agent
Blocked by: 05
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: high
Model rationale: High by rule: it has a `For you:` line, and nothing in the repo can test it. A directive written from memory can log tokens or keep files past 30 days with no gate to show it.

## What to build

The proxy keeps an access log with the address of each request for 30 days, so a run can be linked to where it came from. This ticket writes the exact change and its checks into the internal server doc. The owner applies it on the server.

See "Proxy log" in the spec. The session changes nothing on the server. Apply only after the policy version from ticket 05 is live.

## Acceptance criteria

- [ ] The server doc has a once-only section with the full `log` block for the Caddyfile, ready to paste.
- [ ] Each option in the block is confirmed against the current Caddy documentation for the Caddy version the server runs. The section names that version and the pages read.
- [ ] The logged address is the real client's. The section says what sits in front of Caddy, if anything, and how the block makes Caddy log the client address and not a proxy's. It matches how the app reads the client address.
- [ ] The log holds only the fields the privacy policy names: the address, the time, the path without query values, the browser it named, and the status. Every other field is filtered out.
- [ ] The block keeps log files for 30 days and then removes them, with Caddy's own rotation.
- [ ] The block keeps the `Authorization` value out of the log.
- [ ] The block keeps query values out of the log. If the installed Caddy cannot drop every value, the block drops the query string, and the section says so.
- [ ] The section gives the commands to validate the Caddyfile before the reload, and to reload Caddy.
- [ ] The section gives the manual check: one request appears with the requester's own address, not a proxy's, and a request with a token in its query shows no value.
- [ ] The section says how to undo the change.
- [ ] The At a glance table and the Backups section say that the log exists and that the backup does not copy it.
- [ ] The Changing configuration table is still correct for the Caddyfile row.

For you: apply the block on the server, run the validation and the manual check, and record the result in the deploy log.
