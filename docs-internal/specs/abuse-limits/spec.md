# Spec: Abuse Limits

Status: done
Status note: Closed 2026-12-04. Tickets 01 to 10, last landing 0ed3f04. Review: spec text corrected; 1 gap deferred, see Open Items. Gates green on 2026-12-04.
Spec session: abuse-limits — spec

## Problem Statement

A scripted run against the API showed what staff cannot see and what one account can still cost.

- 🕵️ **No attribution.** The proxy keeps no access log, so a run leaves no address. Staff can pause a network but cannot report one.
- 🔕 **No signal.** Staff learned of the run by chance, from a strange listing in review. Hundreds of refused requests raised no alert.
- 💾 **No ceiling on review storage.** An account can hold any amount of content in review. Each pending listing can write about 105 MB.
- 🐘 **Large parse for a non-owner.** A signed-in account can send a 120 MB body to the update of a listing it does not own. The server parses it, then refuses it.
- 💬 **No comment budget.** One account can post about 1,000 comments in 15 minutes.
- ⏸️ **A pause that leaves writes open.** An address pause stops new accounts, feedback and reports. Publish, comment and like still pass.
- 🪪 **Staff-like names are free.** Anyone can register `admin`.
- 📓 **Secrets in the log.** The request log keeps full query strings. A session token and Patreon callback codes went into the journal that way.

## Solution

Staff can attribute a run, hear about it, and stop its writes. One account has a fixed cost ceiling.

| Area | What changes |
|---|---|
| 🕵️ Attribution | The proxy keeps an access log with addresses, each line gone within 30 days. The privacy policy names it. |
| 🔔 Signal | The server counts refused requests per network, each count gone within 30 days. The daily Summary reports the highest counts. After a week of numbers the owner sets a level, and staff get an alert when one network passes it. |
| 💾 Review storage | One account can hold at most 500 MB in review, new listings and pending updates together. |
| 🐘 Updates | The update route checks ownership before it parses, and has a budget of 30 attempts per account per hour. |
| 💬 Comments | 20 comments per account per 10 minutes. |
| ⏸️ Address pause | A paused network also loses publish, update, comment and new likes. It keeps sign-in, and a like can always be taken back. |
| 🪪 Names | Registration and rename refuse a fixed list of staff-like names. An existing non-staff holder is flagged, and the app asks for a rename. |
| 📓 Log | The request log keeps query keys and drops their values. |

Staff pass every budget and the review cap. Trusted authors do not: trust is about content review, not load.

The work ships in three parts, in this order:

1. **Limits, names, and the policy text.** The ownership check, the update and comment budgets, the staff exemption, the review cap, the reserved names, the query keys, and the new policy text in the repo. The owner publishes the policy version after this deploy.
2. **Attribution.** Only after that version is live: the wider pause, the refused-request counts, and the proxy log.
3. **The alert.** After one week of counts, the owner sets the level and the alert turns on. No deploy.

## User Stories

**Attribution**

1. As an admin, I want the proxy to log each request with its address, so that I can link a run to where it came from.
2. As an admin, I want that log kept about a month, so that a run I find late still has its addresses.
3. As an admin, I want that log removed after 30 days without action from me, so that the server holds no address longer than the policy says.
4. As a player, I want the privacy policy to name the address log and its 30 days, so that I know what the server keeps.
5. As an admin, I want the proxy log to hold no query values and no session token, so that the log is not a new place for secrets.

**Signal**

6. As an admin, I want the server to count refused requests per network per day, so that a run shows up as a number.
7. As an admin, I want the daily Summary to hold the highest counts, so that I can read a run the next morning and pick a level from real numbers.
8. As a player, I want those Summary figures to hold no network hash and no account, so that a report cannot identify me.
9. As a player, I want the counts removed after 30 days and named in the privacy policy, so that the server keeps nothing the policy does not say.
10. As an admin, I want to set the alert level from a week of real numbers, so that the alert does not fire on normal traffic.
11. As an admin, I want one urgent message and one mail when a network passes the level, so that I hear about a run while it happens.
12. As an admin, I want the alert to send once per run and arm again when the network goes quiet, so that one run is one alert.
13. As an admin, I want the alert off until I set a level, so that the first deploy cannot send false alarms.
14. As an admin, I want a failed alert mail or a failed count write never to slow or fail a request, so that the signal cannot hurt the service.

**Review storage**

15. As an admin, I want one account limited to 500 MB in review, so that review storage has a known ceiling per account.
16. As an author, I want a world and its required dictionaries to pass in one go, so that the cap does not break a normal release.
17. As an author, I want pending updates and new listings counted together, so that the rule is one number I can understand.
18. As an author who edits something that already waits, I want only the difference counted, so that a fix to my own pending work is not refused.
19. As an author at the cap, I want a refusal with a reason the app can show, so that I know to wait for a decision.
20. As an admin, I want a refused publish to write nothing to disk, so that the cap protects the disk.
21. As an admin, I want a request that declares no size counted at the largest size the server accepts, so that leaving the size out is not a way past the cap.
22. As a trusted author, I want my approved publishes never counted, so that work that skips review is not held back.
23. As an admin, I want a trusted author's work that does wait in review counted like anyone's, so that the cap has no second door.

**Updates**

24. As an admin, I want a caller who may not edit a listing refused before the body is parsed, so that an account cannot make the server parse 120 MB for nothing.
25. As a mod who edits another account's listing, I want the update to pass as it does now, so that moderation still works.
26. As an admin, I want 30 update attempts per account per hour, so that a script cannot loop large updates on its own listing.
27. As an author, I want that budget far above normal use, so that saving often never stops me.

**Comments**

28. As a reader, I want one account limited to 20 listing comments per 10 minutes, so that a script cannot flood a thread.
29. As a commenter over the budget, I want a clear refusal, so that I know to wait.

**Address pause**

30. As a mod, I want a paused network to lose publish, update, comment and new likes, so that a pause stops what an abusive network does.
31. As a guest on a paused network, I want to take back a like I gave before, so that the promise in the privacy policy holds.
32. As a player on a shared network that is paused, I want to keep sign-in and reading, so that another person's abuse does not lock me out.
33. As a paused player, I want the refusal to say when the pause ends, so that I know when to try again.
34. As staff, I want to pass a pause on my own network when I am signed in, so that I can still moderate.
35. As a player, I want the privacy policy to name every action a pause covers, so that the policy matches what the server does.

**Names**

36. As a player, I want staff-like names refused at registration, so that nobody can pose as staff.
37. As a player, I want the same refusal on a rename, so that the list has no second door.
38. As a player, I want capital letters to make no difference to the list, so that `Admin` is refused as `admin` is.
39. As an admin, I want an existing non-staff holder of such a name flagged, so that the app asks them to rename.
40. As staff, I want to keep a name on the list, so that a real staff account is not flagged.

**Limits for staff**

41. As staff, I want the publish, update and comment budgets and the review cap not to apply to me, so that a bulk action never gets a 429.

**Log**

42. As an admin, I want the request log to show which query keys a request had, so that I can still read the shape of a request.
43. As a player, I want no query value written to the log, so that a token or a callback code in a URL is never stored.

**Policy**

44. As a player, I want one policy version for these changes and the Tier history edit, so that I answer at most one prompt.
45. As an admin, I want the proxy log, the counts and the wider pause to start only after that version is live, so that the server never does what the policy does not say.

## Implementation Decisions

### Order of checks

Every check that can refuse runs before the body parser. The orders are:

| Route | Order |
|---|---|
| Publish | Sign-in, terms, pause, budget, review cap, parser |
| Update | Sign-in, terms, pause, budget, ownership, review cap, parser |
| Comment create | Sign-in, pause, budget, parser, validators |
| Like, both routes | Parser (100 kb), the like budget, sign-in on the account route, then the pause |

### Review cap

- The cap is **500 MB per account**: what its **Pending listings** and its **Pending updates** hold.
- **Held bytes** are the sizes on disk of each one's content file and thumbnail file. No size is stored, so the check reads the files.
- The check adds the request's **declared length** to the held bytes. A request with no declared length counts as the parser's limit of 120 MB.
- A request that **replaces** held files subtracts what its target already holds: an edit to a Pending listing, or an edit that joins a Pending update.
- It applies to every submission that will **wait for review**, from any non-staff account. That includes a **Trusted author**'s **Resubmission** and a Trusted author's edit that joins a waiting update. A submission that is approved at once is never counted or refused.
- Whether a submission will wait is decided without the body: from the account for a publish, and from the listing row for an update.
- Over the cap, the server answers `429` with `code: "REVIEW_FULL"` and `params: { capMb }`, and writes nothing.
- A rejected listing does not count until a Resubmission.
- Rulings for ticket 02, 2026-12-04:
  - **A Resubmission** is checked as held bytes plus the declared length. The rejected listing's own files are the request's target: they become held and the request replaces them, so they cancel out. A Resubmission that changes only names can so bring back its old files unchecked, once per rejection. That is accepted: only a mod's reject can start it, and the other rule could refuse an author's fix to their own work.
  - **Waiting is read from the listing row, not from the review setting.** An edit to a Pending listing is counted with the setting off. A publish with the setting off is approved at once and never counted.
  - A held file that is missing on disk counts as zero.
- The number lives in one config module, beside the publish budget.

### Budgets

| Route | Budget | Key |
|---|---|---|
| Publish | 30 attempts per hour (exists) | Account |
| Update | 30 attempts per hour (new, its own budget) | Account |
| Listing comment create | 20 per 10 minutes (new) | Account |

- Every budget counts refused attempts too.
- **Staff skip all three.** This changes the publish budget that is live, which limits staff today.
- The skip is an option of the account limiter, set on these three budgets only. The feedback budgets keep limiting staff. (Ruling for ticket 01, 2026-12-04.)
- Sign-in comes before the parser on comment create, so a signed-out request with a bad body gets `401`, not `400`.
- The comment budget covers listing comments only. Feedback replies keep their own rules.
- Production's busiest account posted 7 comments in 10 minutes, so 20 is safe.

### Ownership before the parse

- The update route looks the listing up and refuses a caller who may not edit it, before the large parser runs.
- The rule is the controller's own: the author, or an account that can moderate that author. It moves into one shared helper that both places call, so the two cannot drift.
- A listing that does not exist gets today's `404` and body from the pre-parse check, so its body is never parsed. One effect: a missing id with an invalid body gets `404`, not the validator's `400`. (Ruling for ticket 01, 2026-12-04.)

### Address pause

- The existing pause check also guards publish, update, listing comment create, and both like routes.
- On the like routes it refuses **a new like only**. A press that takes a like back always passes, for an account and for a guest. This keeps the guest take-back ahead of every guard, as it is today.
- A signed-in staff account passes. The guest like route has no account, so nobody passes as staff there.
- Sign-in, reading, and downloads are not guarded.
- The refusal keeps `403`, `code: "ADDRESS_BLOCKED"` and `until`. Its message no longer lists the actions.
- Rulings for ticket 06, 2026-12-04:
  - On the like routes the pause refuses only a press with `liked` true. A take-back passes, and a malformed press passes to the controller's own `400`.
  - There the pause sits after the like budget, and after sign-in on the account route. A paused press still uses the like budget.
  - The message is "Some actions from your network are paused. Try again later." Clients read the code.
  - The full list a pause covers: registration, feedback threads and replies, reports, publish, update, listing comment create, and a new like on both routes.

### Reserved names

- A fixed list in the username config: `admin`, `administrator`, `moderator`, `mod`, `staff`, `support`, `formamorph`, `official`, `system`.
- The check uses the folded name, the same fold every username lookup uses. An exact folded match is refused. Look-alikes are out of scope, and so is a name split by a space, which folds to an underscore.
- Registration and rename answer `400` with `code: "USERNAME_RESERVED"`.
- A schema step sets the required-rename flag on each **non-staff** account whose folded name is on the list. It has no column or index to guard on, so it runs on every boot and changes nothing once no such account is left. It logs the count when it flags one.
- Rulings for ticket 03, 2026-12-04:
  - The refusal order is invalid, then reserved, then taken. The check lives in the one username rule, so a rename suggestion that would be a listed name is null.
  - The refusal covers every account, staff too. Staff keep a listed name they hold; nobody takes a new one.
  - The step only sets the flag. An account demoted from staff is flagged on the next boot, and a flagged account later made staff stays flagged.
  - The step's own once-only deploy section, with the backup and a count of holders before the deploy, belongs to ticket 03. Ticket 05's deploy-order section links to it.
- The flag makes the app ask for a rename, as it does for accounts flagged by earlier steps. The rename gate setting is off in production and this work does not change it, so nothing is refused. A suspended holder cannot rename and stays flagged.

### Request log

- A logged URL keeps its path and its query keys, with every value removed: `?token=&page=`.
- A key is the text before the first `=` of a segment. Keys are logged as sent: not decoded, in order, repeats kept (`?a=&a=`).
- **A segment with no `=` is dropped.** Its text can be a secret, such as a bare token. A query that holds only such segments logs as a bare `?`, so the line still shows that a query was sent. (Ruling for ticket 04, 2026-12-04.)
- **A key longer than 32 characters is dropped,** as a segment with no `=` is. Real keys are short and a token is long. The longest key the API reads is far under that.
- **Known limit:** a short secret sent as `secret=` cannot be told apart from a key with an empty value, so it is logged. Closing that needs a key allowlist, which is out of scope.
- This covers both log classes, the journal and the routine day files. Routine lines are classed by path, so nothing else changes.
- The existing request-log tests assert query values. They change with this.

### Refused-request counts

- The server counts requests it answers with `401`, `403`, `404` or `429`, per network hash and UTC day, one figure per status.
- The counter sits ahead of the global rate limit, so that limit's `429` answers count.
- The Formamorph AI path is not counted. Its refusals are already recorded as **Refusal totals**.
- Counts are kept **in memory and written once a minute**, never one write per request. A failed write is logged and dropped. The counter has a flush for tests and for shutdown, as the daily request log does.
- Rows are kept for **28 past days**. The retention sweep removes them. A row holds a whole day, so 28 keeps every count under the 30 days the policy states. The close review found the first build kept a count up to 31 days; the period was 30 then.
- The daily **Summary** gains `refusedRequests`: the five highest per-network totals of the end day, each with its four status figures, as numbers only. It holds no network hash, no comparison day and no mean. The existing `refusals` key is a different thing and keeps its name.
- **Null or empty.** A day before counting began, or past retention, is null. A counted day with no refused request is an empty list, a real zero.
- Rulings for ticket 07, 2026-12-04:
  - `refusedRequests` sits at the top level of the daily Summary, beside `end`, because `end` is also built for the comparison day.
  - Each entry is `{ total, unauthorized, forbidden, notFound, tooMany }`, highest total first.
  - Every response with one of the four statuses counts, the server's own `404` for an unknown path included. A request with no client address is not counted: it has no network.
  - A row is past retention when its day is before today (UTC) minus the retention period. The Summary is null for the same days.
  - The first counting day is written at boot, when the minute timer starts, only when absent.
- Rows alone cannot tell "not counted" from "none refused". So an internal setting stores the first counting day, written once when the counter first runs.

### Refusal alert

- A new admin-only setting holds the level: a count and a window in minutes, each with bounds the validator checks. It is **null by default, and null means off**.
- The alert reads its own **in-memory window per network**, not the daily rows.
- When one network passes the level, admins get one urgent message, and the staff address gets a mail when it is set. The message names the count and the window. It holds no address and no hash.
- It arms again once that network stays under the level for one full window.
- The alert state lives in memory only, so no hash is stored for it. A restart during a run can send one more alert.
- A failed mail is logged and never repeated or thrown.
- Rulings for ticket 08, 2026-12-04:
  - The setting is `refusal_alert_level`: `{ count, windowMinutes }` or null. `count` is a whole number from 1 to 100000, and `windowMinutes` from 1 to 1440.
  - A network passes the level with **more than** `count` refused requests inside the trailing window. It counts what the daily counts count.
  - The message is one sentence: "One network made more than {count} refused requests within {windowMinutes} minutes." Its subject is "Refused requests: one network passed the alert level".
  - A change of the level drops all alert state in memory, so the new level starts clean.
  - The window state drops a network once it is idle for one full window, so memory stays bounded.
  - With a level set and a day whose `refusedRequests` is null, no Callout is listed. An empty list is a value of 0. The limit is the level at the time the Summary is built.

### Settings screen (client)

The Server Settings screen in the client gets one row pair for the alert level. It is admin-only.

| Label | Hint | Value |
|---|---|---|
| Refusal Alert Level | Sets how many refused requests from one network raise an alert | A whole number, or empty |
| Refusal Alert Window | Sets how many minutes the count may span | A whole number of minutes, or empty |

- The two fields are **one setting**. Both empty writes null, which turns the alert off. One empty and one filled is refused, by the screen and by the server's validator.
- Rulings for ticket 10, 2026-12-04:
  - The pair is checked and written on Enter in either field, or when focus leaves the pair. A move between the two fields writes nothing, and an unchanged pair writes nothing.
  - After any refusal, from the screen or from the server, both fields keep the typed values. The message is an error toast, so no row moves.
  - Each row gets an info control, as every number row on that screen has. The new copy for the toast and the info controls is the owner's to read after the landing.
- The labels never say "burst". Burst Size and Burst Window on that screen belong to likes.
- This is client work, in the client repository. The server part is the setting and its validator.
- Until the row ships, the owner can write the setting through the settings route.

### Summary Callout

The Telemetry Summary spec owns the Summary contract. Its session agreed to this shape on 2026-12-04.

- One Callout, `refused_requests_high`. Its value is the highest per-network total of the day. Its limit is the alert level's **count**.
- It is raised when the value is **more than** the limit. A value equal to the limit raises nothing.
- This is a **daily comparison**. The alert compares a window of minutes, so a day can raise the Callout with no alert sent.
- **One Callout, never one per network.** With no hash, entries could not be told apart; the five totals are in `refusedRequests`.
- **While the level is not set,** the Callout is listed with a null value, as every Callout with an unset limit is. An unset level then never reads as a pass.

### Daily report

- The daily health task prompt in the server doc gains one rule: for a `refused_requests_high` Callout with a null value, print the day's `refusedRequests` in one line.
- That scheduled task does not exist on the owner's machine yet. The Telemetry Summary spec session makes the three tasks, on the owner's word. Until then, the figures are read from the Summary on request.
- The plan was that the Telemetry Summary spec session adds the key, the Callout row and the prompt rule to its spec. That spec closed, and its session ended, before the counts ticket landed. So the server doc and this spec hold the contract for `refusedRequests` and `refused_requests_high`.

### Proxy log

- Caddy gets a `log` directive that writes an access log with the client address, kept **28 days** of files so that no line passes 30 days, then removed by Caddy's own rotation.
- **The policy states what the log holds,** and ticket 09 must keep the log to that: the network address, the time, the request path without its query values, the browser it named, and how the server answered. No password, no session token, no account. A field outside that list is filtered out. (Ruling for ticket 05, 2026-12-04.)
- The policy also says that staff can match a log line to an account by the time of a request, for abuse only, and that the log and the counts are not removed early when an account is deleted.
- **The logged address must be the real client's.** If a proxy sits in front of Caddy, the log would hold the proxy's address unless Caddy is told to trust it. The implementer finds out what sits in front, and matches how the app itself reads the client address.
- Rulings for ticket 09, 2026-12-04:
  - Caddy can filter only named query keys, so the log drops the whole query string and holds the path alone.
  - Method and host are not in the policy's list, so both are dropped. The app's own request log holds the method, and a line there matches by time.
  - Caddy's fixed fields (time, level, logger name, message) stay. None holds data about the requester.
  - Files are kept **28 days**, not 30. Caddy removes whole files by roll date, so a line can outlive the setting by up to two days; 28 keeps every line inside the policy's 30.
  - Nothing sits in front of Caddy on this server, so the logged address is the client's.
  - Caddy's error log in the journal writes the full request, query included, when the proxy fails. That is a follow-up, outside this ticket.
- The log must hold no `Authorization` value and no query values. The implementer confirms how the installed Caddy version does both, from its current documentation, before the change.
- The backup script does not copy this log.

### Privacy policy

The policy text carries three edits:

1. A security log: the address of each request, kept 30 days.
2. Refused-request counts: a count per network hash and day, for guests too, kept 30 days.
3. The pause sentence, which now names publish, update, comment and new likes.

Whether the version needs a re-accept is the owner's call at publish time.

**What happened, 2026-12-04.** The plan was one version with the Tier history text. Another deploy published the Tier history text first, with a re-accept, as acceptance version 9. The three edits here were published later the same day, without a re-accept by the owner's choice, so the acceptance version stayed 9.

### Deploy order

The policy publish reads the policy file from the deployed checkout. So the text ships first and the behavior ships after the publish. Each part gets a once-only section in the server doc.

1. **Part 1** deploys with a database backup, because it carries the rename step. It also carries the policy text, which changes nothing a reader sees.
2. **Publish** the policy version from the part 1 checkout.
3. **Part 2** deploys the wider pause and the counts. Then add the Caddy directive and reload Caddy.
4. **Part 3**, one week later: the owner writes the alert setting.

The alert's code (ticket 08) deploys with part 2, or in any later deploy before step 4. The alert stays off while the setting is null. The settings row (ticket 10) ships with a client release; until then the owner writes the setting through the settings route. (Ruling for ticket 05, 2026-12-04.)

**What happened, 2026-12-04.** Tickets land on `main` as they finish, and a deploy pulls all of `main`, so parts 1 and 2 could not deploy apart without a branch. The owner chose one deploy of tickets 01 to 08 with the publish right after. The server counted refusals for about 30 seconds before the publish. The Caddy block was applied the same day, after the publish. Only step 4 is left.

### Glossary

Add **Address pause** (with the actions it covers), **Review cap**, **Reserved name**, **Refused-request count**, and **Refusal alert**. The alert is not a **Burst**, which is a term for likes.

## Testing Decisions

A good test here sends a request and reads the answer or the stored row. It does not read middleware order or call a limiter directly.

| Seam | Covers |
|---|---|
| HTTP requests against the shared app | Budgets, the review cap, the ownership check, the address pause, reserved names, the stored count rows |
| The Summary builder | The `refusedRequests` figures, null before the first counting day, an empty list for a counted day with none, no hash, and the Callout with a null value, under, at, and over the limit |
| The schema boot test | The rename flag on existing reserved names, that staff are not flagged, and that a second boot changes nothing |
| The request-log line | Query keys with no values |

- **Before the parse** is proven the way the publish gate tests do it: send a body that is not JSON, and expect the gate's status, not the parser's `400`.
- **Each budget** is tested at its number from the config module, with a second account that still passes, and with a staff account that is never refused.
- **The review cap** does not upload 500 MB. The test puts held files of real size on disk for seeded pending rows, then sends a normal publish. It asserts the refusal, that no file was written, the replace rule, the no-declared-length rule, and a Trusted author's Resubmission.
- **The pause** is tested on each new route, with a staff pass, and with a guest take-back that still succeeds on a paused network.
- **The counts** are tested over HTTP through the counter's flush, for today's row. The Summary test seeds rows for a past day, because the builder reads past days only.
- **The alert** is tested for: off when the setting is null, one send per run, re-arm, and no throw on a failed mail.
- Each new guard is broken once to prove that its test fails.
- **Prior art:** the publish gate tests, the global rate limit test, the address pause tests, the disk-full alert tests, the boot schema test, the anonymous like tests, and the daily Summary tests.
- **The Caddy log** has no test seam. The deploy section lists a manual check: one request appears with an address, and a request with a token in its query shows no value.

## Out of Scope

- A pause on sign-in.
- Any change to what a suspended account can read.
- Turning the rename gate on.
- Turning Tier history on. The policy version meets its condition; the switch stays the owner's step.
- Removal of the accounts from the run. They stay suspended.
- Look-alike names, such as a digit in place of a letter.
- A decode check on thumbnail bytes.
- A unique index on contest entries.
- Client screens for `REVIEW_FULL` and `USERNAME_RESERVED`. An older client shows its generic error. The one client item in scope is the settings row for the alert level.

## Open Items

- 📏 **The alert level.** Set on 2026-12-23: 200 refused requests in 10 minutes.
- 📅 **The daily Callout is always raised.** `refused_requests_high` compares a whole day's total with the 10-minute count. One polling client makes about 1,728 refused requests a day, so the Callout passes 200 every day.
- 🔁 **Polling clients.** Old clients get a steady `403` on a route they poll. The per-status figures show it. If it fills the highest counts, exclude that route before the level is set. In the first minute after the deploy, 14 of 16 refusals were `403`.
- 📓 **Caddy's error log.** When the proxy fails, Caddy writes the full request, query included, to the journal. The access log block does not change that.
- ⚙️ **Alert cost.** The alert reads the level setting once per refused request, and holds up to the count plus one request times per network seen in the last window. Neither was measured under load.
- 🗜️ **Compressed bodies and the review cap.** The cap counts the declared length, and the parser inflates a compressed body. A small declared length can so write up to about 105 MB, and one account can pass the cap by about one body. Found by the close review; deferred.
- 🧹 **Inline edit-rights checks.** Five controller paths still write the owner-or-moderator rule inline and could call the shared helper.

## Further Notes

- This spec describes patterns only. No account name, listing title, or address from the run belongs in the code, the tests, or a commit. The evidence backup was deleted on 2026-12-23. The deploy log in `docs-internal/server.md` says why.
- The publish gate, the publish budget, the error-log fix, and the comment-read check are already live.
