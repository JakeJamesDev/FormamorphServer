# 01: Start, end and cancel

Status: ready-for-human
Blocked by: None (can start immediately)
Recommended model: Claude Sonnet 5.6 (`claude-sonnet-5-6`)
Reasoning effort: medium
Model rationale: No named risk: each transition is one synchronous transaction, the spec settles every rule, and the failing-trigger tests check the result.

## What to build

The Event transitions module exists. It starts, ends and cancels Events, each one whole or not at all. When a Notice can't be saved, nothing has changed, and the next sweep or a second Cancel works. Staff can no longer cancel a Decided Contest or an ended announcement.

See "The module", "Start and end" and "Cancel" in the spec. Announcing and editing keep today's behavior here. Ticket 02 moves announce in, and ticket 03 moves edits in.

## Acceptance criteria

- [x] The module offers the sweep and cancel. Start and end stay inside it. The sweep keeps its four callers: boot, every hour, the Event read routes, and create. *(`EventTransitions` exports `sweep` and `cancel`; the four callers are unchanged (read))*
- [x] Each transition is one immediate transaction. It reads the Event again inside, takes the time once, and checks the state before it writes. *(read of `src/models/EventTransitions.js`)*
- [x] A start whose Notice fails records nothing, and the next sweep posts one Notice. The same holds when the step that records the Notice fails. *("records nothing when …", both cases)*
- [x] An end whose closing Notice fails leaves the pinned Notice up. The next sweep takes it down and posts the closing Notice once. *("leaves the pinned Notice up …")*
- [x] An Event that fails in a sweep is logged with its ID and doesn't stop another one that is due. *("logs its ID and still starts the other")*
- [x] Cancel answers `200` for a scheduled Event, a running Event and a Contest in Judging. It releases the Entries in the same transaction. *("answers 200 for a Contest that is …"; `tests/eventsAdmin.test.js` for announcements)*
- [x] Cancel answers `409` for a Decided Contest and for an ended announcement, each with its own text. Nothing changes, and no Audit log line is written. *("answers 409 for …", both cases)*
- [x] A cancel answers `500` when its Notice fails, and also when the release of the Entries fails. The Event isn't canceled, the pinned Notice is up, and the Entries stay. The retry answers `200`, posts one Notice and releases the Entries. *("changes nothing when … fails", both cases)*
- [x] A second cancel answers `200`, posts nothing and logs nothing. This holds for an announcement whose window has passed since. It still releases an Entry that is left. *("a second cancel", both cases)*
- [x] A Contest that closed but wasn't swept gets the cancel Notice only. An Event with no start Notice posts nothing. *("posts the cancel Notice only …"; `tests/eventsAdmin.test.js` "says nothing about an event …")*
- [x] The tests for the two cancel rows of the spec's Problem Statement table fail on main. *(ran the new file against the base sources: both failed)*
- [x] Tests that call start, end or cancel directly go through the sweep or the route. Their expected texts don't change. *(moved in the Event and Notice text suites)*
- [x] The internal server docs have an **Event transitions** section beside **Listing publish**, with start, end and cancel. *(`docs-internal/server.md`)*

## Landed

The review ran two agents. The spec session added one rule during the build: end requires a recorded start Notice.

**Not verified**

- None.

**For you**

- Nothing to judge in the app. The change is server only, and production needs a deploy before the live Contest's results.
