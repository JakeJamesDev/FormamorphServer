# 03: Event edits

Status: ready-for-human
Blocked by: 02
Recommended model: Claude Opus 5.6 (`claude-opus-5-6`)
Reasoning effort: high
Model rationale: Named risk, concurrency: an Event can end, be canceled, be deleted or get another Poster while a Poster is being saved, and a wrong order loses the live Poster or reopens a closed Contest.

## What to build

A closed Contest can't reopen, and a canceled Event stays as it is. Staff can still extend a running Event, or close it now with an end in the past. They can correct text and the Poster until a cancel. A Poster edit that is refused or fails leaves no file behind.

See "Edit" in the spec. Ticket 02 blocks this one only because both change the module and its docs section.

## Acceptance criteria

- [x] The module offers the check for an edit, and the edit itself. The edit checks again and writes in one transaction. *(by inspection of `EventTransitions.checkEdit` and `edit`; tests: an Event that changes while its Poster is saved)*
- [x] An invalid body gets `400` from the route, as today. The module checks the cancel first, then the type, the start, the end and the overlap. *(tests: the order of the checks; an invalid body on a canceled Event)*
- [x] A canceled Event answers `409` to a text edit, a Poster edit and a moved end. *(test: an edit of a canceled Event)*
- [x] A changed end answers `400` once the end has passed: for a Contest in Judging, a Decided Contest and an ended announcement. The Entries of the Contest in Judging stay locked. *(test: an end that has passed)*
- [x] An end in the same minute as the stored one counts as unchanged. A text edit during Judging that sends the end without its seconds answers `200`, and the stored end doesn't change. *(test: an end in the same minute as the stored one)*
- [x] On a started Event, a changed end that is already past stores the time of the request, and the next Entry is refused. An end before the start still answers `400`. *(test: a past end on a started Event)*
- [x] A scheduled Contest moved wholly into the past stores the dates as sent. It doesn't clash with a Contest that ran between those dates and now. *(test: a scheduled Contest moved wholly into the past)*
- [x] An Event canceled while the Poster is being saved answers `409`. The old Poster stays, and no new file remains. *(test: answers 409 when it is canceled, and keeps the old Poster only)*
- [x] An Event deleted while the Poster is being saved answers `404`, and a failed write answers `500`. Neither leaves a new file. *(tests: answers 404 when it is deleted; a Poster edit whose write fails)*
- [x] Two Poster edits at once leave one file, the one that the Event uses. *(test: leaves one file after two Poster edits at once)*
- [x] An edit posts no Notice. After "close now", the next read of the Events posts the closing Notice. *(test: closes the Contest at the time of the request; eventsAdmin: never re-fires the notices)*
- [x] The tests for the two edit rows of the spec's Problem Statement table fail on main. *(ran red before the change: both edits got `200`)*
- [x] The Event admin test that extends a Contest into another one uses a running Contest and dates relative to now. It still expects the overlap `409`. *(eventsAdmin: refuses an edit that extends a contest into another one)*
- [x] The **Event transitions** section of the internal server docs covers edits. *(docs-internal/server.md)*

## Landed

Reviewed by the two review agents. Gate: npm test. Every guard of the edit was broken once, and a test caught each one.

An edit with an invalid body for an Event that doesn't exist now answers `400`, not `404`, because the route checks the body first.

**Not verified**

- None. No test shows that the check and the write share one transaction. I read it in the code.

**For you**

- Nothing to judge in play.
