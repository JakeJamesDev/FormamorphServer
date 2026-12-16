# Spec: Account status

Status: ready-for-agent
Spec session: account-status — spec

Server work only. Uses the GLOSSARY.md words **Account status**, **Suspension**, Audit log, Anonymous Like, Install, Tier. Comes from the second 2026-12-16 architecture review, candidate A.

## Problem Statement

An account's status (Normal, Flagged, Suspended) is read and changed in many places, and the places disagree.

A Suspension with an end lifts "on the next read of the account". That rule holds only where a caller remembers to call the shared lift. Three readers check the status directly. Until the hourly sweep runs, they treat an ended Suspension as live:

| Reader | What a player sees after the end, before the sweep |
|---|---|
| 🔗 Patreon link callback | The link is refused. |
| ❤️ Anonymous Like from an Install the account claimed | The like is refused with `ACCOUNT_SUSPENDED`. |
| 🏅 Supporter wall | The member's flair is hidden. |

The Feedback search writes the correct SQL condition by hand. The staff user list runs the whole sweep first. That gives three different ways to answer one question.

Five controller checks repeat the suspended refusal after `protect` already refused every write. They cannot run, and they disagree on whether an admin is exempt.

The staff status change is controller code. It validates the length, sets or clears the end, revokes sessions and writes the audit entry. The timed-suspension feature touched 10 source files.

## Solution

One **Account status** module answers "what is this account's status now" and makes every status change.

- A read of one account lifts an ended Suspension, logs `suspension_expired` once, and returns the row as it now stands.
- A list query uses one condition from the module. That condition counts an ended Suspension as over from its end, before the lift.
- A staff status change goes through one call. The call sets the status and the end, revokes sessions on a new Suspension, and writes the audit entry.
- The module holds `protect`'s suspended refusal.

The three readers above move to the module, so the bugs close. The five checks that can never run are deleted.

Players and staff see the same responses as before, except for the three fixed bugs.

## User Stories

1. As a player whose Suspension ended, I want to link my Patreon membership at once, so that I don't wait for an hourly sweep I can't see.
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
19. As staff, I want a public profile to show once the end has passed, as today, so that the lift reaches profiles.
20. As the server, I want the lift logged once with no actor, even when two paths lift the same row, as today, so that the log has one entry per lift.
21. As the server, I want a lift to read the row back, so that a Suspension staff renewed since the read is not lifted.
22. As the server, I want the hourly sweep to keep lifting accounts that never sign in, so that every ended Suspension reaches Normal and gets its entry.
23. As a maintainer, I want one module for every status read and change, so that a rule change touches one file.
24. As a maintainer, I want no caller to read `suspended_until` or compare the status to `suspended` itself, so that a new reader can't drift.
25. As a maintainer, I want one SQL condition for "suspended now", so that list queries agree with row reads.
26. As a maintainer, I want the dead suspended checks gone, so that no one copies a check that disagrees with `protect` on admin exemption.
27. As a maintainer, I want `protect` proven as the one gate for those routes, so that deleting the checks loses nothing.
28. As a test author, I want the rule cases to run against the module, so that one test names one rule.
29. As a test author, I want one HTTP test per reader, so that the wiring stays covered.
30. As a test author, I want a test for each of the three bugs that fails on main, so that the fix is proven.

## Implementation Decisions

### The module

- A new **Account status** module takes in the current suspension constants and helpers, the shared lift, and the hourly sweep. The old modules go away or become private to it.
- Its interface has these parts:
  - **Read one account.** Takes a user row, or nothing. Lifts an ended Suspension, logs `suspension_expired` with no actor once, and reads the row back. This is today's lift, moved.
  - **Suspended-now condition.** The SQL text a list query puts in its `WHERE`. It counts an ended Suspension as over from its end. It takes the current instant as a bound parameter. It matches the Feedback search's condition of today.
  - **Lift all due.** Today's sweep. The staff user list keeps calling it before it reads, so that its page, its status filter and its count show no ended Suspension.
  - **Change status.** Takes the actor, the target row, the new status, and an optional length in days. It validates the status and the length, sets or clears the end, revokes sessions when the account becomes suspended, and writes `user_suspended` or `user_unsuspended` with the end in the snippet. It writes no entry when the status and end are unchanged.
  - **Refusal.** The body `protect` sends to a suspended account: the end in UTC to the minute, or no date, and `suspendedUntil`.
- The module answers validation errors with a value that names the error. The controller maps that to the HTTP response, with today's status codes and text.

### Callers

- `protect` reads the account through the module and uses the module's refusal. Its order of gates stays: Privacy Policy, then Suspension, then rename.
- The Patreon link callback and the Anonymous Like read the account through the module, so they lift on read. The like keeps its own text and `ACCOUNT_SUSPENDED` code.
- The claimed-Install lookup returns the columns the module's read needs.
- The Supporter wall and the Feedback search use the module's condition.
- The public profile by id and by name, the name-mention lookup, sign-in and the staff target lookup keep lifting on read through the module.
- The staff status route keeps the permission ladder, the reserved account guard, the role change and its `role_changed` entry. It calls the module for the status part. Status and role in one body stay one request. One user write covers both, as today.
- The account-deletion check on a suspended account stays. It reads the status from the row `protect` already lifted.
- The five checks in listing create, listing update, comment create, comment update and changelog changes are deleted. Each of those routes uses plain `protect`.

### Unchanged

- No schema change. `status` and `suspended_until` stay as they are.
- No change to any response body, status code or audit action name.
- The Discord bot does not read account status.

## Testing Decisions

- A good test calls the module's interface or an HTTP route and checks what a caller sees: the returned row, the response, the audit rows, the sessions. It never checks how the module does it.
- Two seams, both on the scratch database, with no fakes:
  - **The Account status module** for every rule case: lift before and after the end, lift with no end, a lift racing a renewal, two lifts logging once, the condition against rows on both sides of the end, each status change and its audit entry, session revoke on a new Suspension only, validation of the length.
  - **HTTP**, one wiring test per reader: `protect` on a write, the Patreon link callback, the Anonymous Like, the Supporter wall, the Feedback search, the profile and name lookup, the staff list, the staff status route. Plus one test per deleted check, proving `protect` refuses that route.
- The three bug tests are written first and fail on main: an ended, unswept Suspension does not block the Patreon link, does not block an Anonymous Like, and does not hide wall flair. Each has a matching test that a Suspension before its end still blocks or hides.
- The existing suites for timed suspensions and suspended access stay green through the move. Cases that test a rule move down to the module once the module tests cover them. HTTP cases that test wiring stay.
- Prior art: the timed-suspensions suite (lift, sweep, audit, staff list), the suspended-access suite (`protect` on writes), the supporters-wall suite, the Patreon link suite, and the Anonymous Likes suite.

## Out of Scope

- Readers of an account's Tier (review candidate E). The wall uses this module's condition, nothing more.
- Erasure and account merge (review candidate D).
- The listing content gate (morning candidate 3) and content delivery (candidate B).
- Any client change. The client sees the same responses.
- A status history table or new audit actions.

## Further Notes

- The like's guard on a claimed Install only refuses a new like. A removal stays allowed, as its comment says.
- The staff user list's sweep-first behavior is kept on purpose. A condition alone would leave the row's `status` and `suspended_until` showing the old Suspension.
