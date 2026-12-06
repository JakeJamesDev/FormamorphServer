# 04: Changelog edits through Submit

Status: ready-for-agent
Blocked by: 02
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: medium
Model rationale: Medium by default: a clear-scope change the changelog tests check. Opus, not Sonnet, because no in-repo example exists for the new entry point, and the check order is a rule the gates only show with the new test.

## What to build

The three changelog routes send a **Listing edit** with one changelog operation to Submit. A new entry point, Changelog entry ids, tells a route which entries the editor's edit acts on, so the route never asks if the edit holds. An author gets the same replies and the same statuses as before.

See ruling R3, "The module's interface" and "What stays where" in the spec.

## Acceptance criteria

- [ ] Changelog entry ids takes the listing and the editor. It answers the approved entry ids, plus held creates and minus held deletes when the edit would be held.
- [ ] The three routes use it for the entry cap and for the 404. None of them asks if the edit holds, and none calls the Pending update model's merge.
- [ ] Submit makes a create's entry id on both paths, and takes the entry date under one name.
- [ ] Submit's outcome carries the entry: the stored row when Applied, the sent entry when Held. The routes do not read the entry again.
- [ ] Each route keeps its body checks and its check order. A test through HTTP pins that an edit to a missing entry with a bad body answers 404, held and live.
- [ ] A create at the entry cap is refused on both paths with today's status.
- [ ] A changelog edit does not raise the Revision and does not move the update date, held then approved or live.
- [ ] The parity table from ticket 02 gains rows for a create, an edit and a delete.
- [ ] The changelog tests pass unchanged. A test that needs an edit to pass is reported to the spec session as a finding, and work stops until it is answered.
- [ ] A mutation check is recorded: held creates left out of Changelog entry ids turns a test red.
- [ ] The full suite time is reported before and after.
