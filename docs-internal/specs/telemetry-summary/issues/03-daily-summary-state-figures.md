# 03: Daily Summary: state figures

Status: ready-for-agent
Blocked by: 02
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: medium
Model rationale: Default model and effort. It reads five existing modules (reconcile, mail health, storage, moderation queues, Feedback), each with its own rules, and no single example covers them.

## What to build

The `daily` Summary gains the figures that describe the server now: Patreon reconcile, unconfirmed pledges, mail, storage, moderation queues, and bug counts. With this ticket the daily report is complete.

See "State sections" and "Callouts" in the spec.

## Acceptance criteria

- [ ] State sections are read at run time, carry the time of the read, and ignore the end day.
- [ ] Patreon: the reconcile's count of failures in a row, and the age of the oldest unconfirmed pledge among links with a Tier.
- [ ] Mail: the bounce and complaint rates and the level from the mail report, with its `measured` value.
- [ ] Storage: each disk's used fraction and its days-until-full forecast, from the storage report.
- [ ] Queues: targets with an open Report, Pending listings, and Pending updates.
- [ ] Bugs: bug reports and crash bug reports filed on the end day.
- [ ] Callouts `reconcile_failing`, `pledge_unconfirmed_near`, `mail_rates`, `disk_level`, and `crash_reports` follow the spec's table.
- [ ] `reconcile_failing` is raised at 3 failures in a row and not at 2.
- [ ] `mail_rates` is raised only when the mail report has measured rates and is at its alert level or above.
- [ ] Each of those Callouts has a test at its limit and a test below it.
- [ ] A server with no Patreon setup, no mail history, or no storage measurement gives null sections and no Callout.
- [ ] The storage section works without the R2 keys.
- [ ] No account id, Patreon user ID, username, or email appears anywhere in the JSON.
- [ ] The internal server doc has the daily task prompt. The prompt puts Callouts first with value and limit, gives one line per section, and answers in one line when there is no Callout.
