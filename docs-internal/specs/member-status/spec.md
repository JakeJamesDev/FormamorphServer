# Spec: Member Status

Status: done
Status note: Closed 2026-12-06. Tickets 01–05, last landing 3699f73. Review: spec text corrected; four findings fixed in 4b4dee7. Gates green on 2026-12-06: 4,755 tests in 55.0 s. Not deployed: the two fixes after the landings (5cbbcab, 4b4dee7).
Spec session: member-status — spec

## Problem Statement

The server reads one thing about a Patreon member: the **Tier** the member is entitled to. That hides most of what happens before a supporter leaves.

- A member who cancels keeps the Tier until the paid period ends. The server sees nothing until the Tier drops, so the owner learns of a cancel weeks late.
- A member whose charge fails loses the Tier. The server cannot tell a failed charge from a cancel.
- The server counts paying members and linked accounts per Tier, but no report shows the two side by side.
- Free members are not counted at all, so the owner cannot see how large the group that can still convert is.
- The weekly report counts canceled supporters only from the day **Tier changes** started to record. Earlier months are blank.
- The daily report's Patreon line reads only the state of the **Patreon reconcile**. It says nothing about the members.

## Solution

The **Patreon reconcile** reads more of each member and gives each one a **Member status**. The server stores that status on each **Patreon link**, and stores counts with no id for the whole member list.

| Member status | Meaning |
|---|---|
| `active` | Pays, and the next charge is due |
| `pending_cancel` | Canceled, and still has paid access |
| `declined` | The last charge failed |
| `former` | Was a patron, and has no paid access |
| `free` | Free member, never a patron |

Once per UTC day, the reconcile also reads each member's pledge history. From it the server stores **Pledge event totals**: counts per day of starts, cancel requests, upgrades, downgrades, and declined charges. The first read fills every past day that Patreon still has, so the reports get history from before this feature.

The daily and weekly **Summaries** get the new numbers, and the weekly Summary gets two new **Callouts**.

| Where | What the owner sees |
|---|---|
| 🩺 Daily health | Pending cancels, declined charges, free members, and members against linked accounts per Tier, each beside the same weekday last week |
| 📈 Weekly trends | The same levels at the end of the week against the week before, the week's Pledge event totals, cancel requests per month, and each linked supporter in `pending_cancel` with the last 14 days of Formamorph AI use |
| 🔔 Callouts | `cancel_requests_rise` and `declined_charges_rise`, in the weekly Summary |

The work ships in four parts, in this order:

1. The privacy policy version that names the new stored fields.
2. Member status on the links, and the new **Supporter totals**.
3. The daily history read and the Pledge event totals.
4. The Summary sections, the Callouts, and the owner's report tasks.

## User Stories

1. As the owner, I want to know how many members canceled but still have paid access, so that I see lost income before it happens.
2. As the owner, I want pending cancels counted per Tier, so that I see which Tier loses members.
3. As the owner, I want to know how many members have a failed charge, so that I can tell a payment problem from a cancel.
4. As the owner, I want the count of free members, so that I know how many people can still convert.
5. As the owner, I want paying members beside linked accounts per Tier, so that I see how many supporters never linked the app.
6. As the owner, I want each of these numbers beside the same weekday last week, so that I see the direction and not only the level.
7. As the owner, I want the daily report's Patreon line to show these numbers, so that it no longer reads "not measured".
8. As the owner, I want the week's count of cancel requests, so that I see churn in the week it starts.
9. As the owner, I want the week's count of declined charges, so that I see a billing problem in the week it starts.
10. As the owner, I want the week's count of new pledges, upgrades, and downgrades from Patreon's own history, so that the numbers cover members who never linked.
11. As the owner, I want cancel requests per month from before this feature, so that I can compare this month with earlier ones.
12. As the owner, I want a Callout when cancel requests rise to more than twice the week before, so that a push tells me about it.
13. As the owner, I want a Callout when declined charges rise to more than twice the week before, so that a push tells me about it.
14. As the owner, I want neither Callout to raise on fewer than 3 events, so that one cancel in a quiet week sends no push.
15. As the owner, I want each linked supporter in `pending_cancel` listed with the last 14 days of Formamorph AI use, so that I can see what the supporter met before the cancel.
16. As the owner, I want that list to use labels and no ids, so that the report names no person.
17. As the owner, I want the list to show when each supporter's paid access ends, so that I know how long I have.
18. As the owner, I want a gifted membership counted as `active`, so that it does not read as a pending cancel.
19. As the owner, I want a number that was not read to show as not measured, so that I never read a missing value as zero.
20. As the owner, I want the status page to show the new rows, so that I read them in the same place as the other reports.
21. As a supporter, I want the server to store only my status and my paid-through date beyond what it stores today, so that it holds no payment details.
22. As a supporter, I want those fields deleted when I unlink or delete my account, so that nothing stays after I leave.
23. As a supporter, I want the privacy policy to name the new fields before the server stores them, so that I am told first.
24. As a Patreon member who never linked an account, I want the server to keep no row about me, so that only a count includes me.
25. As a supporter in `pending_cancel`, I want to keep my Tier and Formamorph AI until my paid access ends, so that the new status changes nothing I paid for.
26. As a supporter with a declined charge, I want the server to treat my Tier exactly as it does today, so that the new status changes no entitlement.
27. As an admin, I want a failed history read to leave the links and the reconcile's failure count as they are, so that a history problem raises no reconcile alert.
28. As an admin, I want the hourly read to stay small, so that the reconcile stays fast.
29. As an admin, I want the history read to run again on the next hourly run after a failure, so that a bad hour does not lose a day.
30. As an admin, I want nothing new stored while the `tier_history` setting is off, so that one setting still controls all supporter history.
31. As a developer, I want the Member status derived in one place, so that the links, the totals, and the Summaries agree.
32. As a developer, I want the Pledge event totals rewritten whole on each history read, so that a late or corrected event repairs itself.

## Implementation Decisions

### Member status

- One function derives the Member status from a member's fields. Every consumer calls it.
- The rules, in order:
  1. No patron status: `free`.
  2. Patron status `declined_patron`: `declined`.
  3. Patron status `former_patron`: `former`.
  4. Patron status `active_patron`, a next payment of 0, and not gifted: `pending_cancel`.
  5. Any other `active_patron`: `active`.
- The Member status never changes a Tier, an entitlement, or `checked_at`. The Tier rules stay as they are.
- The glossary gets **Member status**, **Paid-through date**, and **Pledge event totals**.

### The member read

- The hourly member read also requests the patron status, the next charge date, the next payment amount, and the gifted flag. It does not request the last charge status: no rule uses it (ruling 1).
- The next payment amount is read only to derive the status. It is never stored and never appears in a Summary.
- No lifetime or pledge amount is requested.
- The parsed member gains `status` and `paidThrough`. `paidThrough` is the next charge date for a `pending_cancel` member and null for every other status.

### Patreon link

- The link row gains two nullable columns: the Member status and the Paid-through date.
- The link model stays the one writer. The same write that sets the Tier sets both fields.
- A link whose member is absent from the list gets a null status and a null date.
- A failed read changes neither field.
- Unlink and erasure delete them with the row.
- The Member status records no change history. A Tier change is still the only row written on a change.
- The Paid-through date is stored as a UTC day, with no time of day (ruling 12).
- Both fields are current state, so they are written while `tier_history` is off, as the Tier is (ruling 13).
- A webhook's ending delivery sets both fields to null with the Tier, and the read it asks for sets them again (ruling 14).
- A new link stores both fields from its first member read. A failed read or an absent member stores null for both (ruling 15).
- The weekly **Pending cancels** list the links in `pending_cancel` when the Summary is built, not at the end of the week. An entry holds a label, the Tier (null with no mapped Tier), the tenure range, the Paid-through day, and the use figures. The entries are in order of the Paid-through day. The section is a count and the entries, or null (ruling 16).

### Supporter totals

- Each member read that sets the links also stores these counts for its UTC day, under the existing rules (the day's last read is its value, kept forever, no id):
  - `pending_cancel` members per Tier.
  - `declined` members.
  - `former` members.
  - `free` members.
- Members per Tier and linked accounts per Tier are stored today and do not change.
- Nothing is stored while `tier_history` is off.

### The history read

- Once per UTC day, after the first member read that sets the links, the reconcile reads the member list again with each member's pledge history.
- The Patreon client gets one new call for it. It returns events only: a date, a type, and a payment status. It returns no member and no user.
- The read is separate from the hourly read because it is much larger: close to 1 MB on 2026-12-06.
- A failed history read logs, stores nothing, and does not count as a reconcile failure. The next hourly run tries again. A stored day marks the last success.
- The first read is also the backfill. No separate import exists.

### Pledge event totals

- Counts per UTC day, with no id, stored with the Supporter totals: pledge starts, cancel requests (`pledge_delete`), upgrades, downgrades, and declined charges (an event with payment status `Declined`).
- Each history read rewrites the counts for every day its events cover, today included. A day with no event in a covered range reads zero. A day before the first event reads null.
- Nothing is stored while `tier_history` is off. The history read is not made at all then (ruling 8).
- A declined charge is any event with payment status `Declined`, whatever its type. The live read saw five event types (`pledge_start`, `subscription`, `pledge_delete`, `pledge_upgrade`, `pledge_downgrade`) but did not join the type to the payment status. An unknown type is counted as nothing (ruling 9).
- The day of the last successful history read is a Setting that staff cannot change (ruling 10).
- A member read that a webhook delivery voids starts no history read (ruling 11).
- A read with no events, or one whose earliest event is later than before, clears the stored days before its first event. Those days read null again.
- A weekly week entry of the totals carries `coveredFrom` and `coveredThrough`: the first and the last day of the week that a read covered.

### Summaries

- The daily Summary's Patreon section gains the day's last counts: pending cancels per Tier, declined, free, and members and linked accounts per Tier. The same-weekday comparison and the mean follow the rules of the other daily figures.
- The weekly Summary gains:
  - The same counts at the end of the week and at the end of the week before.
  - The week's Pledge event totals against the week before.
  - Cancel requests per month, over the 12 calendar months that end with the end month.
  - **Pending cancels**: each link in `pending_cancel`, labeled `p1`, `p2`, ..., with its Tier, its tenure range, its Paid-through date as a day, and the same 14-day Formamorph AI use figures as a canceled supporter. No account, no Patreon user id, no username.
- A count with no stored day is null, never zero.
- A server without Patreon set up keeps a null section.
- The Summary script reads the env file before it loads any config, so the Patreon setup in that file counts.
- The daily counts sit inside the Patreon section, as one entry with the end day, the week before, and the mean. The rest of that section still ignores the end day (ruling 2).
- The mean of a figure covers the 7 days that end on the end day. A day with no stored count is skipped, and the mean is null when no day has one (ruling 3).
- A day stored before this feature has members and linked counts and null status counts (ruling 4).
- The weekly status counts sit in the existing supporters entries of the week and the week before, beside the members and linked counts. They are not a new section (ruling 6).
- The weekly history weeks carry the same status counts, so the report can show their trend (ruling 18).
- The weekly Summary has the `former` count. The daily Summary does not (ruling 7).
- A `pending_cancel` member with no mapped Tier is in no per-Tier count, the same as the members per Tier (ruling 5).

### Callouts

- `cancel_requests_rise`: the week's cancel requests are more than 2 times the week before, and at least 3.
- `declined_charges_rise`: the week's declined charges are more than 2 times the week before, and at least 3.
- Both are weekly Callouts. Both limits live with the other Callout limits.
- Neither raises when either week has a null count.
- A partly covered week counts as it is. Coverage is one range from the first event to the last read day, so only the current week can miss its last days, and that can only lower its count (ruling 17).

### Privacy policy

- A new policy version ships before any new field is stored.
- "Linking Patreon" adds the two stored fields to its list.
- The daily counts sentence adds that counts cover the whole member list and hold no id.
- The AI assistant paragraph adds that a supporter who has canceled, and still has access, is included under a label in the same way as one whose pledge ended.

### Report tasks

- The owner's daily and weekly task prompts get the new rows and the two Callout codes. They live on the owner's machine, outside the repository.
- The status page's Callout labels get the two new codes.

## Testing Decisions

A good test here drives the feature from outside and reads what a consumer reads. It does not call the status function directly when a reconcile or a Summary can show the same result, and it does not mirror the derivation rules in the test.

- **Seam 1: the fake Patreon client.** A test sets the fake's member list and history, runs a reconcile, and reads the link rows and the Supporter totals. Covered here: each Member status rule, the gifted case, an absent member, a failed read, `tier_history` off, the once-per-day history read, its retry after a failure, its independence from the reconcile failure count, and the rewrite of a covered day. Prior art: the Patreon reconcile tests and the supporter totals tests.
- **Seam 2: the Summary builder.** A test seeds the database, builds a Summary, and reads its JSON and Callouts. Covered here: every new figure, null against zero, each Callout at its limit and just under it, the minimum of 3, a null week, and that the pending cancel entries name no account, Patreon user, or username. Prior art: the daily state tests, the weekly trends tests, and the canceled supporters tests.
- **The real client.** The parsing of a member resource and of a history page stays in the existing client test, with a faked fetch.
- **Each guard is proved to fail.** For every new guard, the ticket shows the test go red when the guard is removed.
- No new seam is added.

## Out of Scope

- A row for any Patreon member who has no linked account.
- An import of a Patreon member export.
- Any revenue, pledge amount, or lifetime amount, stored or reported.
- A change to Tier, entitlement, or the Patreon webhook's rules.
- A history of Member status changes per link.
- A message to a member who has canceled or whose charge failed.
- An admin page for these numbers.
- Daily Callouts for the new figures.

## Further Notes

- A read of the live member list on 2026-12-06 confirmed the facts this spec depends on: the member list returns the patron status, the last charge status, the next payment amount, and the gifted flag for every member, and the pledge history returns dated events back to the campaign's first month. Every `active_patron` with a next payment of 0 either had a cancel request as its last event or had no charge at all.
- Two points were not confirmed and belong to the first tickets that touch them:
  - That every `active_patron` with no charge is gifted. The read counted the same number of each but did not join them.
  - That the next charge date of a `pending_cancel` member is the day its access ends.
- The first history read in production succeeded on 2026-12-06 and stored event totals from 2025-09-17. The real reply needs no `user` include.
- Whether a Patreon webhook delivery fires on a cancel request was not tested. The hourly read does not depend on it.
- Patreon's own member export marks a canceled member's Tier as "Free" in some rows and keeps the paid Tier in others. The API fields above do not have that split, so the export is not a reference for the counts.
