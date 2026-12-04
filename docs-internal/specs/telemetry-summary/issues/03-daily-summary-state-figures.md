# 03: Daily Summary: state figures

Status: ready-for-human
Blocked by: 02
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: medium
Model rationale: Default model and effort. It reads five existing modules (reconcile, mail health, storage, moderation queues, Feedback), each with its own rules, and no single example covers them.

## What to build

The `daily` Summary gains the figures that describe the server now: Patreon reconcile, unconfirmed pledges, mail, storage, moderation queues, and bug counts. With this ticket the daily report is complete.

See "State sections" and "Callouts" in the spec.

## Acceptance criteria

- [x] State sections are read at run time, carry the time of the read, and ignore the end day. `summaryDailyState` tests "each carry the time of their read" and "ignore the end day". Storage's `readAt` is the stored check's time (ruling 1).
- [x] Patreon: the reconcile's count of failures in a row, and the age of the oldest unconfirmed pledge among links with a Tier. "the Patreon section" tests. The age is in days, floored to a tenth.
- [x] Mail: the bounce and complaint rates and the level from the mail report, with its `measured` value. "the mail section" tests; `mailRates` in `utils/mailHealth`.
- [x] Storage: each disk's used fraction and its days-until-full forecast, from the storage report. "the storage section" tests; `storedDisks` reuses the report's forecast.
- [x] Queues: targets with an open Report, Pending listings, and Pending updates. "the queues section" test.
- [x] Bugs: bug reports and crash bug reports filed on the end day. "bugs filed" tests; `bugsFiled` in `end` and `weekBefore` (ruling 4).
- [x] Callouts `reconcile_failing`, `pledge_unconfirmed_near`, `mail_rates`, `disk_level`, and `crash_reports` follow the spec's table. One test block per Callout.
- [x] `reconcile_failing` is raised at 3 failures in a row and not at 2. "reconcile_failing" tests.
- [x] `mail_rates` is raised only when the mail report has measured rates and is at its alert level or above. "raises nothing without measured rates, however high" and the at/under pairs.
- [x] Each of those Callouts has a test at its limit and a test below it. Each limit comparison was mutated (`>=` to `>`) and its test went red.
- [x] A server with no Patreon setup, no mail history, or no storage measurement gives null sections and no Callout. Test "are null, and raise nothing…", with Patreon's env removed and 5 failures stored.
- [x] The storage section works without the R2 keys. Test "reads neither the disks nor R2…": R2 env empty, statfs and fetch throw.
- [x] No account id, Patreon user ID, username, or email appears anywhere in the JSON. Test "name no account, Patreon user, username, or email".
- [x] The internal server doc has the daily task prompt. The prompt puts Callouts first with value and limit, gives one line per section, and answers in one line when there is no Callout. `docs-internal/server.md` "Daily health task prompt".

## Landed

**Not verified:**

- None. Every criterion is ticked.

**For you:**

- The daily task's first run: check its report against the JSON it read, as the spec's "Scheduled tasks" says. The task is made after the deploy, from `docs-internal/server.md` "Daily health task prompt".
