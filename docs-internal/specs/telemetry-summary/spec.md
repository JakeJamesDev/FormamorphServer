# Spec: Telemetry Summary

Status: done
Status note: Closed 2026-12-04. Tickets 01 to 07, last landing 3494a38. Review: spec text corrected. Gates green on 2026-12-04.
Spec session: telemetry-summary — spec

## Problem Statement

The server collects telemetry, but nobody reads it on a schedule.

- Each admin report answers one question: Formamorph AI use, active installs, mail, or storage. No one place shows what changed since yesterday or last week.
- A problem shows only when an admin opens the right report on the right day.
- The server keeps each Patreon link's current Tier and overwrites it on every change. It cannot say how many supporters started, canceled, upgraded, or downgraded in a week.
- When a supporter cancels, nothing connects the cancellation to what that supporter met in Formamorph AI before it: errors, refusals, slow replies, or a spent budget.
- Bug reports arrive in Feedback one at a time. There is no regular review of what is new and what is still open.

## Solution

The server builds a **Summary**: one JSON document per kind, with the numbers, the comparison to the earlier period, and a list of **Callouts** for values outside their limits. Three scheduled tasks on the owner's machine read a Summary over SSH and write a short report.

| Report | When | Content |
|---|---|---|
| 🩺 Daily health | Every day | Yesterday against the same weekday last week: active installs, Formamorph AI spend and failures, refusals, Pause, Patreon reconcile, mail, storage, queue sizes |
| 🐛 Bug triage | Once a week | New and still-open bug reports, grouped by category and client version, for a review with the owner |
| 📈 Weekly trends | Once a week | The last 7 full days against the 7 before: supporters per Tier, Tier changes, offer funnel, active installs, Builds, Formamorph AI use per Tier, and each canceled supporter's last 14 days |

To make the weekly report possible, the server starts to record **Tier changes**: one row each time a link's Tier changes. Rows live 30 days. Counts per day stay.

The work ships in three parts, in this order:

1. The Summary builder and script, with the `daily` and `bugs` kinds, and their two tasks. No schema, setting, or policy change.
2. Tier changes, supporter totals, and the privacy policy version.
3. The `weekly` kind and its task.

## User Stories

1. As the owner, I want a daily report of server health, so that I see a problem the day after it starts.
2. As the owner, I want the daily report to say "all normal" in one line when there is no Callout, so that a quiet day costs me no time.
3. As the owner, I want yesterday's active installs beside the same weekday last week, so that a weekend dip does not look like a loss.
4. As the owner, I want yesterday's Formamorph AI spend against the daily ceiling, so that I see a Pause coming.
5. As the owner, I want the provider's spend beside the recorded spend, so that I see a metering gap.
6. As the owner, I want the share of failed calls and the failure causes, so that I see a provider problem.
7. As the owner, I want refusals per Refusal code, so that I see when players hit a limit more often.
8. As the owner, I want to know whether a Pause happened, so that I can review the ceiling.
9. As the owner, I want the Patreon reconcile's failure count and the oldest unconfirmed pledge, so that I act before supporters lose service.
10. As the owner, I want mail bounce and complaint rates in the daily report, so that I protect the sender reputation.
11. As the owner, I want disk fullness and the days-until-full forecast in the daily report, so that I plan an upgrade.
12. As the owner, I want the count of targets with an open Report, Pending listings, and Pending updates, so that I see a moderation backlog.
13. As the owner, I want the count of new bug reports and new crash reports yesterday, so that a bad release shows at once.
14. As the owner, I want each Callout to carry its value and its limit, so that I can judge how far off it is.
15. As the owner, I want no Callout on a figure with too few events behind it, so that three calls do not raise an alarm.
16. As the owner, I want a Callout whose limit is not set to read as unknown, so that an unset ceiling does not look like a pass.
17. As the owner, I want to ask for the Summary of an earlier day, so that a report my machine missed is still available.
18. As the owner, I want a weekly report of trends, so that I see slow changes a daily view hides.
19. As the owner, I want the number of supporters per Tier at the end of each week, so that I see growth.
20. As the owner, I want the count of Patreon members per Tier beside the count of linked accounts, so that I know how many patrons never linked.
21. As the owner, I want the count of new, canceled, upgraded, and downgraded supporters per week, so that I see churn.
22. As the owner, I want an unlink and an account deletion counted apart from a cancellation, so that neither looks like churn.
23. As the owner, I want an existing patron who links counted apart from a new supporter, so that a link does not look like growth.
24. As the owner, I want a pledge that flaps inside the week counted as no change, so that a stale webhook does not inflate churn.
25. As the owner, I want a member who moves their link to another account counted as no change, so that a relink is not a cancel plus a new supporter.
26. As the owner, I want each canceled supporter's last 14 days of Formamorph AI use, so that I can look for a pain point.
27. As the owner, I want that entry to show failed calls, refusals per code, reply speed, spend against the budget, last active day, and client version, so that I can compare supporters.
28. As the owner, I want a canceled supporter's tenure as a wide range and never as a date, so that the entry does not match the Supporters wall.
29. As the owner, I want canceled supporters named by a label and never by an account id, a Patreon user ID, or a username, so that no identity leaves the server.
30. As the owner, I want the same figures for the supporters who stayed and used Formamorph AI, so that I can tell a pain point from normal use.
31. As the owner, I want the offer funnel's count per step and source beside the week before, so that I see where the offer loses people.
32. As the owner, I want mean DAU per week and MAU per calendar month, so that I see reach.
33. As the owner, I want active installs per Build, so that I see how fast a release spreads.
34. As the owner, I want spend, turns, and active accounts per Tier for the week, so that I see what a Tier costs.
35. As the owner, I want a day with no measurement shown as empty and not as zero, so that a gap does not look like a drop.
36. As the owner, I want a period before Tier changes were recorded shown as unknown, so that the first week is not read as zero churn.
37. As the owner, I want a weekly list of new and open bug reports, so that we triage them together.
38. As the owner, I want each bug with its number, title, text, category, status, client version, age, and reply count, so that I can rank them.
39. As the owner, I want bugs grouped by category and by client version, so that I see a cluster.
40. As the owner, I want bugs that wait on the reporter, on us, and on a release shown apart, so that I know which need work.
41. As the owner, I want the report to suggest and never change a bug's status, so that triage stays my decision.
42. As the owner, I want the tasks to read production through one read-only command, so that a report cannot change data.
43. As the owner, I want no new secret on my machine, so that the reports add no credential to protect.
44. As a supporter, I want my Tier changes deleted after 30 days, so that the server keeps no long history of my pledge.
45. As a supporter, I want the privacy policy to state the recording before it starts, so that I am told first.
46. As a player, I want the privacy policy to say that an AI assistant helps staff read bug reports and usage summaries, so that I know who receives them.
47. As an admin, I want a setting that turns Tier change recording on and off, so that it starts only after the policy is live.

## Implementation Decisions

Rulings from the discussion:

| # | Ruling |
|---|---|
| Q1 | The scheduled tasks read the Summary from a server script over SSH. There is no HTTP route and no new credential. |
| Q2 | Tier change rows live 30 days. Counts per day stay. |
| Q3 | Two test seams: the Summary builder, and the Patreon reconcile and webhook observed through the Summary. |
| Q4 | The privacy policy names the AI assistant as a recipient. The per-supporter entries stay in the weekly Summary. |
| Q5 | Bug titles and bodies go into the bug triage Summary, with a policy line. The reporter does not. |
| Q6 | The work ships in three parts: daily and bugs, then Tier history and policy, then weekly. |

### The Summary

- **One deep module** builds a Summary from a kind, an end day, and a clock. It writes nothing.
- **Three kinds:** `daily`, `weekly`, `bugs`.
- **Period sections** cover full UTC days only. `daily` is the end day against the same weekday one week before, with the 7-day mean. `weekly` is the 7 days up to the end day against the 7 before. The end day defaults to yesterday.
- **State sections** are read at run time and say so with a time: disk fullness, the reconcile failure count, the oldest unconfirmed pledge, mail rates, queue sizes, and open bugs. They ignore the end day.
- **Storage** comes from the newest stored rows of the hourly storage check, with their measured time, and not from a live disk read. The builder stays synchronous, and a stopped storage check shows as an old time.
- **Unconfirmed pledge age** is the time since the oldest check among links with a Tier. A link never checked uses its creation time.
- **Bugs filed** on a day is a period figure. It is in the end day and in the comparison day.
- **Bounded reads.** The existing usage report includes today and has no end date, so the Summary does not call it. The Summary reads the models with a start and an end. These reads exist and are reused: calls, turns, accounts, cost, and provider spend per day; refusals per day and code; active installs per day and Build; months; mail per day; storage. These reads are new: failed calls and failure causes per day; spend, turns, and active accounts per Tier for a period; funnel counts per step and source for a period; usage per Spend subject for a period.
- **Empty values.** A value with no measurement is null, never zero.
- **Formamorph AI days.** A day with no usage row is a real zero: the service ran and nobody called, and an outage must show as zero. The same holds for refusals. The figures are null only for a day older than the usage retention cutoff, where the rows are deleted. Active installs are null before counting began. Provider spend is null when no row holds it.
- **7-day mean.** The 7 days that end on the end day, over measured days only, for each per-day number. It is null with no measured day.
- **No identity.** No account id, Patreon user ID, Spend subject, turn id, username, email, or exact pledge date appears in any Summary.
- **Funnel.** Counts per step and source for both weeks. No conversion ratio: the totals count events, so a ratio can pass 100%.

### Callouts

- A Summary has a `callouts` list. Each Callout has a code, the value, and the limit. An empty list means nothing is outside its limits. A Callout raised per item also names its item: `refusal`, `rate`, or `disk`. `paused` has the Pause time as its value and a null limit.
- The limits are constants in one config module. They are starting values; the owner tunes them after the first weeks of reports.
- The table's wording governs each limit. "More than" raises nothing at the exact limit. "Reached" raises at it. A minimum is met at its exact value.
- A minimum applies to the day or week the table names. For `installs_drop` it is the comparison day last week, so a large drop is never hidden by the low count it caused. For the other daily Callouts it is the end day.
- `refusals_rise` gives one Callout per Refusal code. `mail_rates` gives one per rate, bounce or complaint. `spend_gap` compares the two figures of one stored provider-spend row, in either direction.
- `cancellations_rise` is raised only when the earlier week is recorded from its first day. One recorded day against seven would raise falsely.
- A Callout that needs a limit the server does not have is listed with a null value. One example is a daily ceiling that is not set.

| Code | Raised when | Minimum |
|---|---|---|
| `installs_drop` | The day's active installs are more than 20% under the same weekday last week | 100 installs last week |
| `spend_near_ceiling` | The day's spend reached 80% of the daily ceiling | none |
| `paused` | A Pause started on the day | none |
| `spend_gap` | Provider and recorded spend differ by more than 10% on the day before the end day, because provider figures settle late | $1 recorded |
| `failure_rate` | More than 5% of the day's calls failed | 50 calls |
| `refusals_rise` | A Refusal code's total is more than twice the same weekday last week | 20 refusals |
| `reconcile_failing` | The Patreon reconcile has failed 3 or more times in a row, the level of the admin alert | none |
| `pledge_unconfirmed_near` | A link with a Tier has gone 3 days unconfirmed | none |
| `mail_rates` | The mail report has measured rates and is at its alert level or above | the mail report's own |
| `disk_level` | A disk is at or above the storage report's first alert level | none |
| `crash_reports` | Two or more crash bugs were filed on the day | none |
| `cancellations_rise` | The week's cancellations are more than twice the week before | 3 cancellations |

### Bugs

- **Open** bugs have the status `open`, `need_info`, `confirmed`, or `pending_release`. **Ended** bugs have `resolved`, `wontfix`, or `duplicate`.
- The `bugs` Summary lists every open bug, plus ended bugs whose last update is in the last 7 days. Feedback keeps no time for a status change, so "ended this week" is an estimate, and the Summary marks it as one.
- Three groups: waits on us (`open`, `confirmed`), waits on the reporter (`need_info`), waits on a release (`pending_release`).
- Each bug has its number, title, body, category, status, client version and platform from its diagnostics, created and updated times, and reply count. The reporter and the other diagnostics stay on the server.
- The bug sections are state sections. The 7 days for ended bugs end at the clock, and the end day does not move them.
- The Summary groups bugs by status group only. The task's report groups them by category and client version.
- Every kind has the same top-level keys: the kind, the time it was made, the end day, and `callouts`. The end day is null for `bugs`.

### Script

- **`npm run summary -- --kind <kind> [--until <day>]`** prints one Summary as JSON on standard output and exits. Prior art: the other command-line tools.
- **Silent run.** npm prints its own banner on standard output before the script. The server doc and every task prompt run `npm run --silent summary -- --kind <kind>`, which leaves the JSON alone. The project gets no `.npmrc` for this: it would hide npm output for every command.
- **Read-only.** The database module gets a read-only switch, read from the environment before the first model loads. The script sets it. The app never sets it.
- The script loads the env file as the other tools do. The storage section reads stored rows only, so it needs no storage path and no R2 key.
- Statement logging is off in the script, so the output is JSON only.
- A wrong or missing kind, or a day that is not a past UTC day, prints the usage line and exits non-zero.

### Tier changes

- **Tier change.** One row each time a Patreon link's Tier becomes a different value. It holds the Spend subject (the Patreon user ID), the Tier before, the Tier after, the pledge start before the change, a cause, and the time. It holds no account.
- **Causes.** `patreon` for a change the reconcile or a webhook made. `link` for a new link. `unlink` for a removed link.
- **One writer.** The Patreon link model writes the row in the same transaction as the Tier write. A write that leaves the Tier the same stores no row; the reconcile sets every link every hour.
- **Late first read.** A link can be stored with no Tier when Patreon's read fails at link time. A change from no Tier to a Tier gets the cause `link` when the link never had a successful read before that write. No time limit applies. A free member who links and pledges later is `new`.
- **Relink across weeks.** A member who unlinks on one account and links on another nets to nothing inside one week. Across a week boundary the weeks show `unlinked` and then `linked`.
- **Old days.** A day older than the 30-day cutoff counts as not recorded, so its figures are null.
- **Setting value.** `tier_history` is true or false. The time it was turned on is kept apart, and saving true again does not move it.
- **Relink to another Patreon user.** The model removes the old link inside the link write. That removal stores an `unlink` change for the old subject.
- **Erasure.** Erasure removes the link through the model inside its transaction, before it deletes the account. The change has the cause `unlink`. Today the link goes by cascade and the model never sees it.
- **Merge.** An account merge moves the link and changes no Tier, so it stores nothing. The row holds no account, so merge needs no rule for the new table.
- **Setting.** A new `tier_history` Setting, off by default, after the `active_installs` precedent. No row and no total is stored while it is off. Turning it on stores the time; turning it off clears the time.
- **Retention.** The retention sweep deletes Tier change rows older than 30 days. The period is its own constant. Formamorph AI usage rows use the `retentionDays` value of the `hosted_ai` Setting, which can differ or be unset.

### Supporter totals

- **Supporter counts.** Each member read that sets the links stores two counts per Tier for the current UTC day: members in the campaign member list, and linked accounts. This covers the hourly reconcile and a webhook's read. The last one of the day is the day's value. A read that fails, or that a later delivery voids, stores nothing. Members count under mapped Tiers only.
- **Day Close.** The retention sweep closes each past UTC day once, in order, and catches up after downtime. A day past the 30-day cutoff is never closed, because its rows are deleted; it stays null. It closes only days that began after `tier_history` was turned on. For each Spend subject it compares the Tier before the day's first change with the Tier after its last. It stores the counts and one `closed` row for the day, so a day with no change differs from a day that was not recorded.
- **Kinds.** `new` (no Tier to a Tier, cause `patreon`), `linked` (no Tier to a Tier, cause `link`), `canceled` (a Tier to no Tier, cause `patreon`), `unlinked` (a Tier to no Tier, cause `unlink`), `upgraded`, and `downgraded`. The cause is the cause of the day's last change. A subject whose day ends on the Tier it started on counts as nothing.
- **Count names.** A count is stored by kind, Tier before, and Tier after.
- **Storage.** One long-format totals table keyed by day and name, as `storage_days` is. Totals are kept forever and only staff read them.
- One schema step adds the Tier change table and the totals table.
- A change that happens while the server is down is seen at the next member read and takes that time.

### The weekly Summary

- **Tier changes in the week** are counted from the Tier change rows, as the net change per Spend subject over the full 7 days. A pledge that ends before midnight and returns after it counts as nothing. Both weeks are inside the 30-day retention.
- **Supporters at a week's end** are the counts of the last day in that week that has stored counts, with that day named. A week with no stored count is null.
- **History range.** The 12 weeks before the two weeks, newest first, on the same 7-day windows. Each week has the sum of its Day Close counts, the number of its days that are closed, and its supporter counts. A week with no closed day is null.
- **History** beyond the two weeks comes from the Day Close totals. A flap across midnight can make a day's total differ from the week's net count. The week's count is the one the report states.
- **MAU.** The end day's month and every stored earlier month, newest first, at most 12. The live month is cut at the end day and says through which day. A closed month that holds days after the end day is null.
- **Builds.** Mean daily active installs per platform and version over the week's measured days. Closed days hold no weekly count of distinct installs.
- **Per-Tier use.** A call counts under the Tier on its own row. A week with any day past the usage retention cutoff is null, never a partial sum.
- **Funnel.** One count per step and source. A week before the first stored funnel day is null.
- **Canceled supporters.** Each subject whose week nets to `canceled` gets an entry under a label such as `c1`. The entry has the Tier it left, a tenure range, and its Formamorph AI use in the 14 days before the change.
- **Two Tiers.** The entry's Tier is the Tier of the week's net change, so the entries add up to the week's counts. The entry also has the Tier held at the cancel, which differs after a downgrade in the same week. The budget share uses the Tier held at the cancel.
- **Tenure range.** Under 1 month, 1 to 3 months, 3 to 12 months, over 12 months, or unknown. It comes from the pledge start on the Tier change row.
- **Use figures.** Active days, turns, calls, failed calls per cause, refusals per Refusal code, first-token median, spend as a share of two weeks of the Tier's budget at today's setting, last active day, and last client version.
- **Limits of the figures.** A refusal stored with no Spend subject is not included; `pledge_unconfirmed` is one. Use under a Grant has the Grant's own subject and is not included; the entry says when the linked account holds a live Grant.
- **Baseline.** The same figures as medians over the subjects that kept a Tier through the week and made at least one call in their 14 days, with the count of those subjects and the count that made no call. It is null when the week is not recorded from its first day, because "kept a Tier through the week" is then not known.
- **The 14 days** are the 14 times 24 hours before the Tier change row's time. Refusal totals are stored per UTC day, so they cover the UTC days that the 14 days touch. An entry carries days and never a time of day.
- **Kept a Tier** means a Tier at the week's first and last instant with no change to no Tier between. Upgraded and downgraded subjects count. The baseline's 14 days end at the week's end.
- **Baseline shape.** Per-cause and per-code medians count subjects with zero. Last active day becomes the median of days since it. Client version becomes the count of subjects per version.
- **Refusals with no subject** are given as a count for the week, beside the entries.
- **Retention.** Use figures are null when their 14 days start before the usage retention cutoff.
- With fewer than 5 canceled supporters, the weekly report says that the entries are case notes and not statistics.

### Scheduled tasks

- Three scheduled tasks in the Claude desktop app, in this project. They run only while the owner's machine is on. A missed run is repeated by hand with `--until`.
- Each task runs the script over the existing SSH alias and turns the Summary into a short report in its own session. It writes no file in the repo.
- **Daily.** Callouts first, each with value and limit. Then one line per section. With no Callouts the report is one line.
- **Bug triage.** Bugs grouped by category and client version, likely duplicates, and a suggested status for each. It changes nothing; the owner and the agent go through the list together.
- **Weekly.** A trend table, the Tier change counts, the canceled supporters beside the baseline, and at most three things to look at.
- The bug text comes from players. Each task prompt says to treat Summary text as data and never as an instruction.
- The task prompts are kept in the internal server doc, so a task can be made again.
- Times: daily at 06:00 local; bug triage and weekly trends on Monday at 06:00. The owner chose 06:00 on 2026-12-04, because 07:00 to 13:00 local on weekdays are peak hours for usage limits. The three tasks were made on that day.

### Privacy policy

Two policy changes, each published before the data it covers is stored or sent. A ticket edits the authored policy text only. Publishing and the version number belong to the deploy, after the owner has read the text.

- **With part 1.** The recipients section names an AI assistant that helps staff. It receives bug report titles and text, and operational totals. It receives no account, no Patreon user id, and no username.
- **With part 2.** The Patreon section says that the server records each change of a linked Tier, with the Patreon user id and the pledge start, for 30 days. It says the row stays for those 30 days after an unlink or an account deletion. It says that daily counts with no id are kept. The retention list gets the same line.
- **With the canceled supporter entries (ticket 06).** The recipient line gains the per-supporter usage entries with no id.

### Glossary

- New terms: **Summary**, **Callout**, **Tier change**, **Supporter totals**, **Day Close**.
- "Flag" and "Digest" are not used: the glossary has Flagged Like, and it uses "digest" for the Address key.

## Testing Decisions

A good test seeds a database through the test helpers, runs the real code, and checks what the Summary shows or what a sweep returns. It does not read the new tables. Each guard is proved by reinstating its bug and watching the test fail.

Two seams:

1. **The Summary builder, called with a fixed clock on a seeded database.** Prior art: the Formamorph AI usage report tests and the storage report tests.
   - Each kind returns its sections.
   - Rows from today and from after the end day are not counted.
   - A day with no data is null and not zero.
   - Each Callout has a test on each side of its limit, as the table words it. A figure under its minimum raises none. An unset ceiling gives a null value.
   - No account id, Patreon user ID, username, or pledge date appears anywhere in the JSON of any kind.
   - A canceled entry covers 14 days and no more. Its tenure is a range.
   - The baseline excludes canceled subjects and subjects with no call.
   - The bugs Summary sorts each status into its group, leaves out the reporter, and lists an ended bug only inside 7 days.
   - The sections built from Tier changes are null before the first recorded or closed day. Supporter counts show from the first read while recording is on, because a count is a snapshot of one read.
2. **The Patreon reconcile and webhook, driven with an injected member list and observed through the Summary.** Prior art: the Patreon reconcile and webhook tests.
   - A member who leaves the list is one `canceled`.
   - An hourly reconcile with no change adds nothing.
   - An ending webhook that the next read reverses counts as nothing in the week, also across midnight.
   - A Tier move up and down counts as `upgraded` and `downgraded`.
   - An unlink and an erasure of a linked supporter each count as `unlinked`.
   - A first link with a Tier counts as `linked`. A link whose first read failed, set by the next reconcile, also counts as `linked`.
   - A relink of one Patreon user to another account counts as nothing. A relink of one account to another Patreon user counts the old subject as `unlinked`.
   - An account merge adds nothing.
   - Nothing is stored while `tier_history` is off. The day it is turned on is not closed.
   - Day Close run twice gives the same totals. After several days down it closes each day.
   - The retention sweep returns the count of rows it deleted, deletes only rows past 30 days, and leaves the totals.
   - A failed or voided read stores no supporter count for the day.

The script gets its own test with a file database in a child process, as the database path test does. It prints valid JSON for each kind, refuses an unknown kind and a future day, and leaves the database file unchanged.

The test setup clears the two new tables by name after each test.

The scheduled tasks are not tested by the suite. The first run of each is checked by hand against the Summary it read.

## Out of Scope

- An Admin Panel tab or an HTTP route for the Summary.
- Mail, push, or chat delivery of a report.
- Cloud-scheduled tasks. The reports run on the owner's machine.
- Why a pledge ended: a declined payment against a cancellation, and Patreon's exit survey. A declined payment that recovers counts as one `canceled` and one `new` when the two fall in different weeks.
- Revenue figures. The Summary counts supporters and never money earned.
- A rolling 30-day MAU. The Month Key allows calendar months only.
- Tier changes from before recording starts. Patreon's history is not imported.
- Grants in the churn counts. A Grant is a staff gift and not a pledge.
- Automatic changes to a bug's status, and automatic replies to reporters.
- A stored time for a bug's status change.
- Tier history longer than 30 days per supporter.

## Open Items

- **When Patreon removes a Tier after a cancel.** UNVERIFIED: nobody has checked whether the entitled Tier ends at the cancel or at the end of the paid month. If it is the month's end, "14 days before the change" measures from the lapse and not from the decision. Part 3 landed with this open, and the server doc says so. A one-time task on the owner's machine checks one real cancellation on 2026-12-10.
- **Journal mode: `delete` (read on production, 2026-12-04).** The database is in rollback mode. While one Summary statement runs, an app write waits for it, up to the connection's 5-second busy timeout. Each Summary read is one short statement and the script holds no transaction, so the wait is the length of one read. Measured on production on 2026-12-04, with the npm and Node start included: `daily` 1.1 s, `weekly` 1.6 s, `bugs` 0.6 s. A move to WAL is out of scope.
- **Live `retentionDays`: 30 (read on production, 2026-12-04).** The canceled entries need 14 days and the weekly per-Tier figures need 14, so both fit.

## Further Notes

- Supporter trends start on the first full UTC day after `tier_history` is turned on. The first weekly report has one period and no comparison.
- Deploy order for part 2: publish the policy version, deploy the schema step with a database backup, then turn `tier_history` on. Whether the policy needs a re-accept is the owner's decision at each deploy.
- Each scheduled task is made after its part is deployed and the script answers on production.
- Small counts can point at a person: one `canceled` in the top Tier in a week can match one name that left the Supporters wall. The totals are staff-only for that reason, and the reports stay in the owner's sessions.
