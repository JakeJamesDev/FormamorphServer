# 01: Start, end and cancel

Status: ready-for-agent
Blocked by: None (can start immediately)
Recommended model: Claude Sonnet 5.6 (`claude-sonnet-5-6`)
Reasoning effort: medium
Model rationale: No named risk: each transition is one synchronous transaction, the spec settles every rule, and the failing-trigger tests check the result.

## What to build

The Event transitions module exists. It starts, ends and cancels Events, each one whole or not at all. When a Notice can't be saved, nothing has changed, and the next sweep or a second Cancel works. Staff can no longer cancel a Decided Contest or an ended announcement.

See "The module", "Start and end" and "Cancel" in the spec. Announcing and editing keep today's behavior here. Ticket 02 moves announce in, and ticket 03 moves edits in.

## Acceptance criteria

- [ ] The module offers the sweep and cancel. Start and end stay inside it. The sweep keeps its four callers: boot, every hour, the Event read routes, and create.
- [ ] Each transition is one immediate transaction. It reads the Event again inside, takes the time once, and checks the state before it writes.
- [ ] A start whose Notice fails records nothing, and the next sweep posts one Notice. The same holds when the step that records the Notice fails.
- [ ] An end whose closing Notice fails leaves the pinned Notice up. The next sweep takes it down and posts the closing Notice once.
- [ ] An Event that fails in a sweep is logged with its ID and doesn't stop another one that is due.
- [ ] Cancel answers `200` for a scheduled Event, a running Event and a Contest in Judging. It releases the Entries in the same transaction.
- [ ] Cancel answers `409` for a Decided Contest and for an ended announcement, each with its own text. Nothing changes, and no Audit log line is written.
- [ ] A cancel answers `500` when its Notice fails, and also when the release of the Entries fails. The Event isn't canceled, the pinned Notice is up, and the Entries stay. The retry answers `200`, posts one Notice and releases the Entries.
- [ ] A second cancel answers `200`, posts nothing and logs nothing. This holds for an announcement whose window has passed since. It still releases an Entry that is left.
- [ ] A Contest that closed but wasn't swept gets the cancel Notice only. An Event with no start Notice posts nothing.
- [ ] The tests for the two cancel rows of the spec's Problem Statement table fail on main.
- [ ] Tests that call start, end or cancel directly go through the sweep or the route. Their expected texts don't change.
- [ ] The internal server docs have an **Event transitions** section beside **Listing publish**, with start, end and cancel.
