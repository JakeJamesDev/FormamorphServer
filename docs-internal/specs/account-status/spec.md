# Spec: Account status

Status: done
Status note: Closed 2026-12-16. Tickets 01–05 done; last landing 396a0dc. Review clean. Closed red on time under load (6 tests in 4 files); those files pass alone. Not deployed.
Spec session: account-status — spec

Server work only. Uses the GLOSSARY.md words **Account status**, **Suspension**, Audit log, Anonymous Like, Install, Tier. Comes from the second 2026-12-16 architecture review, candidate A.

## Problem Statement

An account's status (Normal, Flagged, Suspended) is read and changed in many places, and the places disagree.

A Suspension with an end lifts "on the next read of the account". That rule holds only where a caller remembers to call the shared lift. Three readers check the status directly. Until the next sweep runs, they treat an ended Suspension as live:

| Reader | What a player sees after the end, before the sweep |
|---|---|
| 🔗 Patreon link callback | The link is refused. |
| ❤️ Anonymous Like from an Install the account claimed | The like is refused with `ACCOUNT_SUSPENDED`. |
| 🏅 Supporter wall | The member's flair is hidden. |

The Feedback mention search writes the correct SQL condition by hand. The staff user list runs the whole sweep first. That gives three different ways to answer one question.

Five controller checks repeat the suspended refusal after `protect` already refused every write. They cannot run, and they disagree on whether an admin is exempt.

The staff status change is controller code. It validates the length, sets or clears the end, revokes sessions and writes the audit entry.

The timed-suspension feature was spread wide. Its first commit touched 10 source files. The sweep commit added two more.

## Solution

One **Account status** module answers "what is this account's status now" and makes every status change.

- A read of one account lifts an ended Suspension, logs `suspension_expired` once, and returns the row as it now stands.
- One check answers "is this row suspended". Callers stop comparing the status themselves.
- A list query uses one condition from the module. That condition counts an ended Suspension as over from its end, before the lift.
- A staff status change goes through the module. The module checks the request, sets the status and the end, revokes sessions on a new Suspension, and writes the audit entry.
- The module gives the end in UTC to the minute. `protect` keeps its own refusal body.

The three readers above, and the staff linked-accounts list, move to the module, so the bugs close. The five checks that can never run are deleted.

Players and staff see the same responses as before, except for the fixed bugs.

## User Stories

1. As a player whose Suspension ended, I want to link my Patreon membership at once, so that I don't wait for a sweep I can't see.
2. As a player whose Suspension ended, I want the Anonymous Likes from my app to count again at once, so that the heart works when my Suspension says it has ended.
3. As a supporter whose Suspension ended, I want my flair back on the Supporter wall at once, so that my support shows again from the end time I was given.
4. As a suspended player, I want the Patreon link, the like and the wall to keep treating me as suspended before my end, so that the fix doesn't shorten my Suspension.
5. As a suspended player, I want every write refused with my end time in UTC, as today, so that I know when I can post again.
6. As a suspended player with no end, I want the refusal to say only that I am suspended, as today, so that no false date appears.
7. As a suspended player, I want to read messages and delete them, as today, so that I can still read staff's explanation.
8. As a suspended player, I want account deletion refused as today, so that the Suspension stays on record.
9. As a player who likes a listing from a claimed Install while suspended, I want the existing like text and code, so that the client shows what it shows today.
10. As a player who removes an Anonymous Like while suspended, I want the removal to still work, so that the privacy promise holds.
11. As staff, I want to suspend an account for 1–90 whole days or with no end, as today, so that the moderation tools stay the same.
12. As staff, I want a new Suspension to sign the account out everywhere, as today, so that it takes hold at once.
13. As staff, I want a second Suspension of an already suspended account to keep its sessions, as today, so that a changed end doesn't sign it out again.
14. As staff, I want the audit log to record a Suspension with its end, an unsuspension, and a new end, as today, so that the history is complete.
15. As staff, I want re-saving the same status and end to write no entry, as today, so that the log shows only real changes.
16. As staff, I want a change of account type alone to keep the end, as today, so that a role change doesn't touch a Suspension.
17. As staff, I want Flagged and Normal to clear any end, as today, so that no old end stays on an account.
18. As staff, I want the staff user list to show an ended Suspension as Normal with no end, as today, so that the list matches the account.
19. As staff, I want the linked-accounts list to show an ended Suspension as Normal at once, so that it agrees with the staff user list.
20. As staff, I want a public profile to show once the end has passed, as today, so that the lift reaches profiles.
21. As staff, I want a bad status request refused in today's order, so that the staff tools show the same error for the same mistake.
22. As staff, I want a status and a role in one request to both apply or both fail, so that an account is never half changed.
23. As staff, I want a change to an ended, unswept Suspension to log the lift first with no actor, as today, so that the log credits the server for the lift.
24. As the server, I want the lift logged once with no actor, even when two paths lift the same row, as today, so that the log has one entry per lift.
25. As the server, I want a lift to read the row back, so that a Suspension staff renewed since the read is not lifted.
26. As the server, I want the sweep at boot and every hour to keep lifting accounts that never sign in, so that every ended Suspension reaches Normal and gets its entry.
27. As a maintainer, I want one module for every status read and change, so that a rule change touches one file.
28. As a maintainer, I want no caller to decide on `suspended_until` or compare the status to `suspended` itself, so that a new reader can't drift.
29. As a maintainer, I want one SQL condition for "not suspended now", so that list queries agree with row reads.
30. As a maintainer, I want the dead suspended checks gone, so that no one copies a check that disagrees with `protect` on admin exemption.
31. As a maintainer, I want `protect` proven as the one gate for those routes, so that deleting the checks loses nothing.
32. As a test author, I want the rule cases to run against the module, so that one test names one rule.
33. As a test author, I want one HTTP test per reader, so that the wiring stays covered.
34. As a test author, I want a test for each of the three bugs that fails on main, so that the fix is proven.

## Implementation Decisions

### The module

- A new **Account status** module takes in the current suspension constants and helpers, the shared lift, and the sweep. The old modules go away or become private to it.
- Its interface has these parts:

| Part | What it does |
|---|---|
| **Read one account** | Takes a user row, or nothing. Lifts an ended Suspension, logs `suspension_expired` with no actor once, and reads the row back. This is today's lift, moved. |
| **Is suspended** | Takes a row that came from Read one account. Answers whether the account is suspended. Every caller that asks this question uses it. |
| **Not-suspended-now condition** | The SQL text a list query puts in its `WHERE`. See below. |
| **Lift all due** | Today's sweep. It runs at boot, every hour, and before the staff user list reads. |
| **Check a status change** | Takes the requested status and length. Either can be absent. Changes nothing. Returns a named error, or nothing. |
| **Change status** | Applies a checked change. See below. |
| **UTC minute** | An end as the refusals name it, in UTC to the minute. |

**Not-suspended-now condition**

- It is true for an account that is not suspended at the given instant.
- It counts an ended Suspension as over from its end. A Suspension with no end never ends.
- It takes the table alias of the users table.
- It binds the current instant as a named parameter. The caller passes that instant when it runs the statement.
- It matches the condition the Feedback mention search has today.

**Check a status change**

- It names three errors: an unknown status, a length without a Suspension, and a length that is not 1–90 whole days.
- A length with no status in the request is the second error, as today.
- The controller maps each named error to today's status code and text.

**Change status**

- It takes the actor, the target row, the new status, and an optional length in days.
- It first lifts the target through Read one account. An ended Suspension is then logged as lifted by the server before the staff change.
- It sets the status. It sets the end for a Suspension and clears it for Normal and Flagged.
- It revokes sessions only when the lifted row was not suspended and the new status is Suspended.
- It writes `user_suspended` with the end in the snippet, or `user_unsuspended`.
- It writes no entry when the status and end are unchanged. A change between Normal and Flagged writes no entry, as today.
- It returns the row as it now stands.

### Callers

- `protect` reads the account through the module and asks Is suspended. It keeps its own refusal body and takes the end's text from UTC minute. Its order of gates stays: Privacy Policy, then Suspension, then rename.
- The Patreon link callback and the Anonymous Like read the account through the module, so they lift on read. Both ask Is suspended. The like keeps its own text and `ACCOUNT_SUSPENDED` code.
- The claimed-Install lookup returns the columns the module's read needs.
- The Supporter wall and the Feedback mention search use the module's condition. Neither writes.
- The staff linked-accounts list reports an ended Suspension as Normal, through the module's condition. It does not write.
- The public profile by id and by name, the name-mention lookup, sign-in and the staff target lookup keep lifting on read through the module.
- `shownPublicly` asks Is suspended.
- The account-deletion check on a suspended account stays, and asks Is suspended. Its route does not use `protect`. It uses `protectDeletionRequest`, which runs the same authentication and the same lift.
- The staff user list keeps calling Lift all due before it reads. Its page, its status sort and its count then show no ended Suspension.
- The five checks in listing create, listing update, comment create, comment update and changelog changes are deleted. Each of those routes uses plain `protect`.

**The staff status route**

The route keeps today's order of answers:

| Order | Check | Owner |
|---|---|---|
| 1 | Target not found | Controller |
| 2 | Reserved account guard | Controller |
| 3 | Check a status change | Module |
| 4 | Permission ladder | Controller |
| 5 | Account type checks | Controller |
| 6 | No update data | Controller |

- After the checks, the controller calls Change status when the body has a status.
- The controller then writes the role change, revokes sessions on a real role change, and writes `role_changed`.
- Status and role in one body stay one request. Both writes run in one transaction. A status-only body runs in it too.
- The staff target lookup still lifts before the transaction. A failed write rolls back only what the transaction did.
- A `days` of null keeps today's meaning: no end with Suspended, the second error with Normal or Flagged.
- The status entry comes before the `role_changed` entry, as today.
- A new Suspension with a role change advances the session generation twice. Today it advances once. No caller can see the difference, because any advance signs the account out.

### Unchanged

- No schema change. `status` and `suspended_until` stay as they are.
- No change to any response body, status code, error order or audit action name.
- Response bodies still carry `status` and `suspendedUntil` from the row.
- The Discord bot does not read account status.

## Testing Decisions

- A good test calls the module's interface or an HTTP route and checks what a caller sees: the returned row, the response, the audit rows, the sessions. It never checks how the module does it.
- Two seams, both on the scratch database, with no fakes.

**Seam 1: the Account status module**, for every rule case:

- Lift before and after the end, and lift with no end.
- A lift racing a renewal. Two lifts logging once.
- The condition against rows on both sides of the end, and a row with no end.
- Each named error from Check a status change, with a length and no status among them.
- Each status change and its audit entry. No entry for an unchanged status and end.
- Session revoke on a new Suspension only.
- A change to an ended, unswept Suspension: `suspension_expired` with no actor comes first, and a re-suspension revokes sessions.

**Seam 2: HTTP**, one wiring test per reader:

- `protect` on a write, the staff linked-accounts list, the Patreon link callback, the Anonymous Like, the Supporter wall, the Feedback mention search, the profile and name lookup, the staff list, the staff status route.
- The staff status route, error order: a bad length on a target the actor cannot moderate answers `400`. A length with no status answers `400`.
- The staff status route, status and role in one body: both apply, sessions are revoked, and `user_suspended` comes before `role_changed`.
- The changelog routes (create, update, delete) refuse a suspended account through `protect`. This case is new.
- The suspended-access suite already proves `protect` on listing create, listing update, comment create and comment update. Those four need no new test.
- The sweep still runs at boot.

**The three bug tests**

- They are written first and fail on main.
- An ended, unswept Suspension does not block the Patreon link, does not block an Anonymous Like, and does not hide wall flair.
- Each has a matching test that a Suspension before its end still blocks or hides.
- Today's fixtures in those suites suspend with no end. The bug tests need a new fixture: a suspended row with a past end, written straight to the database.
- A bug test does not run the sweep and does not sign the account in. Either would lift the row and hide the bug.
- The Patreon callback and the like each leave exactly one `suspension_expired` entry. The wall leaves none.

**Existing suites**

- The suites for timed suspensions and suspended access stay green through the move.
- Cases that test a rule move down to the module once the module tests cover them. The case "logs the lift as the server before the staff change" is one of them.
- HTTP cases that test wiring stay.
- Prior art: the timed-suspensions suite (lift, sweep, audit, staff list), the suspended-access suite (`protect` on writes), the supporters-wall suite, the Patreon link suite, and the Anonymous Likes suite.

## Out of Scope

- Readers of an account's Tier (review candidate E). The wall uses this module's condition, nothing more.
- Erasure and account merge (review candidate D).
- The listing content gate (morning candidate 3) and content delivery (candidate B).
- Any client change. The client sees the same responses.
- A status history table or new audit actions.
- The `system` value on the reserved `[deleted user]` row. It is not an Account status. Its readers stay as they are: sign-in, the message recipient count, the admin alert, and the schema step that makes the row.
- `optionalAuth`. It loads the status but nothing decides on it, and it does not lift.

## Further Notes

- The like's guard on a claimed Install only refuses a new like. A removal stays allowed, as its comment says.
- The staff user list's sweep-first behavior is kept on purpose. A condition alone would leave the row's `status` and `suspended_until` showing the old Suspension.
- Flagged has no rule on the server. Only the staff status route accepts it. It is not the rename flag and not a Flagged Like.
- A lift on a GET is not new. The profile routes, the name-mention lookup and the staff list already write on a read.
