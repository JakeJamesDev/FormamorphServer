# 02: Announce results

Status: ready-for-human
Blocked by: 01
Recommended model: Claude Sonnet 5.6 (`claude-sonnet-5-6`)
Reasoning effort: medium
Model rationale: No named risk: it adds one synchronous transaction to the module from ticket 01, the spec gives the order of every check, and HTTP tests check the result.

## What to build

An admin can announce results only while the Contest is in Judging. The Podium, the results Notice and the Decided state are stored together. When the Notice can't be saved, the Contest stays in Judging and Announce Results works again. Players see the results above the closing Notice.

See "Announce" and "Notice order" in the spec. The Podium's own rules and the Podium edit don't change.

## Acceptance criteria

- [x] The checks run in the spec's order: the Event exists, it is a Contest, it isn't Decided, it isn't canceled, its end has passed. The Podium checks come after them. *(by inspection of EventTransitions.announce; test: Decided and canceled)*
- [x] A running, a canceled and a Decided Contest each get `409` with their own text. The Decided text is today's. The tests check each text, and that no Podium, Notice or Audit log line is stored. *(eventTransitions: announce, by state)*
- [x] After a refused early announcement, the Contest still takes an Entry. After its end, the Entry is locked. *(test: refused early Contest)*
- [x] The route hands its Podium check to the module as a function. It runs once, inside the transaction, and its refusals keep their statuses and texts. *(by inspection; test: posts nothing for a bad Podium)*
- [x] A failing results Notice answers `500`. The Contest is still in Judging with no Podium, and its Entries are locked. The retry answers `200` and posts one Notice. *(test: an announce that fails)*
- [x] On a closed Contest that no sweep has reached, announce runs the start and the end that are owed, once every check has passed. The pinned Notice is down, the inbox shows the results above the closing Notice, and a later sweep posts nothing. *(test: closed Contest no sweep has reached)*
- [x] A refused Podium on such a Contest posts nothing. *(test: posts nothing for a bad Podium)*
- [x] Notices with one shared time list the newest first, in the inbox and in the sent list, with no new column. The test uses several Notices and checks the whole order. *(adminMessages: messages of one second)*
- [x] The tests for the two announce rows of the spec's Problem Statement table fail on main. *(ran red before the change: running 200, failed Notice left Decided)*
- [x] The Contest entry test that counts one new broadcast for a tie runs a sweep before it counts. It still expects exactly one more. *(contestEntries: joins two worlds)*
- [x] The Listing review test for a waiting Entry on the Podium also checks the refusal's text. *(listingReview checks the text)*
- [x] Notice text tests that call announce directly go through the route. Their expected texts don't change. *(serverText tests use announceContest)*
- [x] The **Event transitions** section of the internal server docs covers announce. *(docs-internal/server.md)*

## Landed

Reviewed by the two review agents. Gate: npm test.

**Not verified**

- None. No test shows that the Podium check runs inside the transaction. I read it in the code.

**For you**

- Nothing to judge in play.
