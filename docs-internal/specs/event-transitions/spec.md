# Spec: Event Transitions

Status: done
Status note: Closed 2026-12-22. Tickets 01–04, last landing 1496f26; ticket 04 is 0b64b989d in the formamorph repo. Review clean; two weak tests fixed in 6615e6b. Gates green on 2026-12-22: 5,923 tests in 90.5 s. Deployed 2026-12-22 (`8375927`).
Spec session: event-transitions — spec

Uses the GLOSSARY.md words **Event**, **Event transition**, **Contest**, **Judging**, **Decided**, **Entry**, **Podium**, **Poster** and **Notice**. Comes from the 2026-12-21 architecture review, candidate 1. The work is on the server, plus one small change to the app's Event form.

## Problem Statement

An Event starts, ends, is canceled, or has its results announced. Each of these writes several things one after another, and nothing joins the steps. The server also accepts transitions at times when the app hides them.

| What staff do | What happens today |
|---|---|
| Announce results while the Contest still runs | `200`. Entries never lock, new ones still come in, and "has closed" goes out after the results. |
| Announce results, and the Notice can't be saved | `500`, but the Contest is Decided. A retry gets `409`, so players never get the results Notice. |
| Cancel an Event, and the Notice can't be saved | `500`, but the Event is canceled. A retry gets `200`, and players never get the cancel Notice. |
| Move the end of a closed Contest later | The Contest reopens for Entries, also when it is Decided. The banner Notice stays down, and no second closing Notice goes out. |
| Cancel a Decided Contest | It leaves the lists and its Entries are released, but its results Notice stays up. |
| Edit a canceled Event | The edit is accepted, dates included. |

Scratch tests on 2026-12-21 showed all six.

From reading the code: a start Notice that is posted but not recorded goes out again at the next sweep.

## Solution

One **Event transitions** module holds start, end, cancel and announce, and saves every Event edit. Each transition checks the Event's state and saves everything together, or saves nothing.

| Action | Allowed when | Otherwise |
|---|---|---|
| Announce results | The Contest is in Judging | Refused |
| Move the end | The Event is scheduled or running | Refused once the end has passed |
| Cancel | The Event is scheduled or running, or the Contest is in Judging | Refused for a Decided Contest or an ended announcement |
| Edit text or Poster | Any time before a cancel | Refused on a canceled Event |

- After a failed transition, nothing has changed and a retry works.
- On a running Event, an end set to a time already past closes it now, and the server stores the current time.

## User Stories

1. As an admin, I want results refused while the Contest still runs, so that I can't decide it before Entries close.
2. As an admin, I want that refusal to say the Contest is still open, so that I know what to do first.
3. As an admin, I want to close a Contest now and then announce, so that an early decision stays possible.
4. As an admin, I want results refused on a canceled Contest with a text that says so, so that I don't look for a problem in my Podium.
5. As an admin, I want a second announcement refused with today's text, so that a Contest has one set of results.
6. As an admin, I want a failed announcement to leave the Contest in Judging, so that I can press Announce Results again.
7. As an admin, I want a failed cancel to leave the Event as it was, so that I can cancel it again.
8. As an admin, I want a retry after a failure to post the Notice once, so that players hear the news one time.
9. As an admin, I want to extend a running Contest, as today, so that entrants get more time.
10. As an admin, I want the end fixed once it has passed, so that a closed Contest can't reopen by accident.
11. As an admin, I want an end in the past to mean "close now" on a running Event, so that I can close it from a field that only has minutes.
12. As an admin, I want to correct text and the Poster during Judging and after the results, as today, so that the archive reads well.
13. As an admin, I want a text edit accepted when the form sends the old end with it, so that the fixed end never blocks a typo fix.
14. As an admin, I want the start of a started Event to stay fixed, as today.
15. As an admin, I want a Decided Contest to refuse Cancel, so that winners keep their places.
16. As an admin, I want to correct a wrong Podium with the Podium edit, as today, so that I don't need a cancel.
17. As an admin, I want an ended announcement to refuse Cancel, so that players aren't told that a finished Event was canceled.
18. As an admin, I want to cancel a Contest during Judging, as today, so that a bad Contest can still be called off.
19. As an admin, I want a second cancel to succeed and post nothing, as today, so that a double click does no harm.
20. As an admin, I want a canceled Event to refuse edits, so that it stays closed.
21. As an admin, I want the app to show a passed end as read-only, so that I don't meet the refusal.
22. As an admin, I want one Audit log line for each cancel and each announcement that happened, and none for a refused or failed one, so that the log is true.
23. As a contest entrant, I want my Entry locked from the end until the results, so that everyone is judged on the same terms.
24. As a contest entrant, I want no Entry accepted after the results, so that the Contest is fair.
25. As a contest entrant, I want my Entry released when the Contest is canceled, in the same moment, so that my listing is never stuck.
26. As a contest entrant, I want no Entry dated after the stored end, so that the archive makes sense.
27. As a contest winner, I want my place kept after the results, so that nobody can cancel it away.
28. As a player, I want the closing Notice before the results Notice, so that the news reads in order.
29. As a player, I want each Notice once, so that my inbox has no repeats.
30. As a player, I want the pinned Notice to come down when the Event ends or is canceled, so that I don't see old news.
31. As a player, I want no cancel Notice for an Event I was never told about, as today.
32. As a player with a released app, I want the same reply shapes, so that the app works without an update.
33. As the owner, I want a failed start or end to be tried again at the next sweep, as today, so that one bad moment repairs itself.
34. As the owner, I want one failing Event to not stop the others, as today, so that a sweep does all it can.
35. As the owner, I want a failed transition in the server log with the Event's ID, so that I can find it.
36. As the owner, I want a transition to wait while the Discord bot writes, so that it doesn't fail at once.
37. As a maintainer, I want one place that knows when each transition is allowed, so that a new route can't forget a check.
38. As a maintainer, I want every write of a transition in one transaction, so that a new part joins it by default.

## Implementation Decisions

### The module

- It offers five things to its callers: sweep, cancel, announce, the check for an edit, and the edit itself.
- **Start** and **end** stay inside the module. Only the sweep, and an announce that finds them owed, runs them.
- Each transition is one immediate transaction. It reads the Event again inside, takes the time once, checks the state, then writes.
- The module returns the changed Event or a refusal with a status and a text. An Event that is gone is a `404` refusal. The module doesn't know about requests or replies.
- The Event model keeps its reads and its single writes. Routes stop calling the writes that belong to a transition or an edit.
- The sweeper keeps its timer and its four callers: boot, every hour, the Event read routes, and create.
- A cancel or an announce that throws goes to the error handler, as today. The request log line already has the Event's ID, so it needs no new log.

### Start and end

- Start posts the pinned Notice and records it.
- End takes the pinned Notice down. For a Contest it also posts the closing Notice and records it.
- An Event whose whole window passed while the server was down still starts and then ends, as today.
- End waits until the start Notice is recorded. When a start fails, the sweep doesn't end that Event, and the next sweep does both in order. So an Event with no start Notice has told players nothing.
- The sweep catches a failure for each Event, logs it with the Event's ID, and goes on.

### Announce

- The checks run in this order: the Event exists, it is a Contest, it isn't Decided, it isn't canceled, its end has passed. The Podium checks come after them.
- A Contest that isn't in Judging gets `409`. A canceled one and a running one each get their own text. A Decided one keeps today's text.
- The route hands its Podium check to the module as a function. The module runs it inside the transaction, after its own checks, and returns a Podium refusal unchanged. Nothing is checked twice.
- If the sweep hasn't started or ended the Contest yet, announce does that once every check has passed, in the same transaction.
- The transaction then stores the Podium, the time of the announcement, the results Notice and its ID.

### Cancel

- The module first checks whether the Event is already canceled. So a second cancel always answers `200`, also when the Contest was Decided before its cancel, or the announcement's window has passed since.
- A Decided Contest and an ended announcement get `409`, each with its own text.
- The transaction stores the cancel, takes the pinned Notice down, posts the cancel Notice, records it as the closing Notice, and releases the Entries.
- An Event with no start Notice posts nothing, as today.
- A Contest that closed but wasn't swept gets the cancel Notice only, not the closing one.
- A second cancel answers `200` with the Event. It posts nothing and logs nothing. It still releases any Entry that is left, as today.

### Edit

- The route checks the shape of the body first, as today, so an invalid body gets `400`, also for an Event that doesn't exist. The module then checks everything that depends on the stored Event: the cancel, the type, the start, the end and the overlap.
- A canceled Event answers `409` to every valid edit. This check comes before the others in the module.
- An end that differs from the stored one, on an Event whose end has passed, answers `400`. This matches the rule for a moved start.
- The app always sends the end, and its field has no seconds. An end in the same minute as the stored one counts as unchanged, and the stored end stays.
- On an Event that has already started, a changed end that is already past stores the current time. The check that the end comes after the start runs on the sent value first.
- A scheduled Event stores its dates as sent, also when they are past, as create does.
- The overlap check for Contests uses the window that will be stored.
- The Poster is saved to disk between the checks and the write, and the Event can change in that time. So the route asks the module twice: the check before it saves the Poster, and the edit after it. The edit checks again and writes in one transaction.
- If the edit is refused or fails, the route deletes the new Poster file and leaves the old one. If it succeeds, the route deletes the Poster that this write replaced, as the transaction read it.
- An edit posts no Notice. After "close now", the closing Notice goes out at the next sweep. A read of the Events runs one.

### Refusal texts

New texts use American spelling. Texts that exist today don't change.

| Case | Status | Text |
|---|---|---|
| Cancel a Decided Contest | `409` | That contest has already announced its results, so it cannot be canceled |
| Cancel an ended announcement | `409` | That announcement has already ended, so it cannot be canceled |
| Announce on a running or scheduled Contest | `409` | That contest has not ended yet, so its results cannot be announced |
| Announce on a canceled Contest | `409` | That contest was canceled, so it has no results to announce |
| Edit a canceled Event | `409` | A canceled event cannot be changed |
| Move an end that has passed | `400` | An ended event cannot have its end moved |

### Notice order

- Announce can post the closing Notice and the results Notice in the same second. Notice times have no fraction of a second, and the lists break a tie on a random ID.
- Notices of the same second list the newest first: in the inbox and in the sent list. The order they were written in (`rowid`) breaks the tie, so there is no new column.

### Audit log

- Actions, actors, targets and texts don't change.
- The route writes the line after the transaction is saved.

### Unchanged

- The Event read routes and the reply shapes.
- Notice texts in every language, and who sends them.
- The Entry lock, the check for a new Entry, and withdrawing an Entry.
- Create, delete, the Podium checks and the Podium edit.
- Tables and columns.

### The app

- The Event form shows the end as read-only once it has passed, with a hint like the one for the start. The form decides this when it opens, so a changed end is never dropped without a message. If the end passes while the form is open, the server's refusal shows.
- The form then leaves the end out of the edit, as it does with the start. It also skips its check that the end comes after the start, because a "close now" can put both in one minute.
- The app offers Edit until a Contest is Decided or an announcement ends, as today. A later correction goes through the API.
- The server works with the released app, so either side can ship first.

### Docs

- The internal server docs get a short **Event transitions** section beside **Listing publish**.

## Testing Decisions

- A good test makes a request or runs a sweep, then checks what remains: the answer, the Event as the routes show it, the inbox, the Entries and the Audit log. It doesn't check how the module does it.
- To fail a Notice, a test puts a temporary database trigger on the write, as the Listing removal suite does. It then removes the trigger and tries again.
- Two seams, both of which exist.

**Seam 1: the routes over HTTP**

- Announce in each state: running, canceled and Decided get `409`, with no Podium, Notice or Audit line. Each case also checks the text, because a canceled Contest already gets `409` on main from the Podium check. Judging gets `200`.
- After a refused early announcement, the Contest still takes an Entry. After its end, the Entry is locked.
- Announce with a failing results Notice: `500`, still in Judging, no Podium, Entries locked. The retry gets `200` and posts one Notice.
- Announce on a closed Contest that no sweep has reached: the inbox shows the results above the closing Notice, and the pinned one is down. A later sweep posts nothing.
- Cancel in each state: scheduled, running and Judging get `200`. Decided and an ended announcement get `409`, each with its own text, and nothing changes. A second cancel of an announcement whose window has passed since gets `200`.
- Cancel with a failing Notice: `500`, not canceled, the pinned Notice up, Entries kept. The retry gets `200`, posts one Notice and releases the Entries.
- The same cancel failure on the step that releases Entries.
- A moved end after the end has passed: `400` for a Contest in Judging, a Decided Contest and an ended announcement. The Entry lock stays.
- A text edit during Judging that sends the stored end without its seconds: `200`, and the stored end is unchanged.
- An end in the past on a running Contest: the stored end is the time of the request, and the next Entry is refused.
- A scheduled Contest moved wholly into the past stores the dates as sent. It doesn't clash with a Contest that ran between those dates and now.
- A canceled Event refuses a text edit, a Poster edit and a moved end.
- An Event canceled while the Poster is being saved: `409`, the old Poster stays, and no new file remains.
- An Event deleted while the Poster is being saved gets `404`, and a failed write gets `500`. Neither leaves a new file. Two Poster edits at once leave one file.
- Several Notices with one shared time list the newest first, in the inbox and in the sent list. The test sets the shared time and checks the whole order, because a random order can pass with only two.

**Seam 2: the sweep**

- A start with a failing Notice: nothing is recorded, and the next sweep posts one.
- A start whose record step fails after the Notice is written: no Notice remains, and the next sweep posts one.
- An end with a failing closing Notice: the pinned Notice stays up, and the next sweep does both.
- One failing Event doesn't stop another that is due in the same sweep.

**Bug tests**

- Each row of the Problem Statement table gets a test that is written first and fails on main.

**Existing tests**

- The Event, Event admin and Contest entry suites keep their expected results. Two tests need a new setup:
  - "refuses an edit that extends a contest into another one" uses fixed dates in June 2026, which are past. It uses a running Contest and dates relative to now.
  - "joins two worlds that share a place onto that place's line, in one broadcast" closes its Contest without a sweep, so announce also posts the owed Notices. It runs a sweep before it counts, as any read of the Events does on the server.
- The Notice text suites call start, end and announce directly, in part on a running Contest. They move to the two seams. Their expected texts don't change.
- The Event suite calls cancel directly. Those tests move to the route.
- The Listing review suite has a test that a waiting Entry can't be placed. It checks only for `409`, so it also has to check the text. Otherwise a new state refusal could make it pass.

**App**

- The Event form tests cover a passed end: the field is read-only and the edit leaves the end out. A running Event still sends it. When the end passes while the form is open, a changed end is still sent.

**Prior art**: the Event suites, the Contest entries suite, the Listing removal suite for the failing trigger, and the Listing publish suite for a change made during a file write.

## Out of Scope

- An author's edit that is sent before the end and finishes saving during Judging. The Listing edit spec leaves the Entry lock in the routes. This comes from reading the code and wasn't reproduced.
- The Podium checks, the Podium edit, and the names that a Podium keeps after a rename or an Erasure.
- Creating an Event whose whole window is already past. The server still accepts it, then starts and ends it.
- Repairing Events that failed partway before this change.
- Undoing a cancel, or reopening a Contest.
- The other candidates of the review.

## Further Notes

- The user approved the rules, the scope and the test seams on 2026-12-21.
- An adversarial review and a mediation of this spec ran on 2026-12-22. Their edits are folded in. The user approved them, including that the module saves every Event edit.
- A Contest is live in production until 2026-12-25 18:00 UTC. It is the first one these rules can protect if they are deployed before its results.
- The three Events on the public list each have every Notice they should, read on 2026-12-21. Canceled Events aren't on that list, so they weren't checked.
- The original Contest spec in the client repo fixes only the start of a started Event and leaves every other field editable. This spec narrows that rule: a passed end is fixed too.
