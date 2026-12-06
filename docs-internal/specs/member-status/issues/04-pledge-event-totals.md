# 04: Daily history read and Pledge event totals

Status: ready-for-agent
Blocked by: 01
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: high
Model rationale: High by rule: it adds a second read to the reconcile, which shares one in-flight read between the hourly run and the webhook, so it touches concurrency. A history read that counts as a reconcile failure, or runs every hour, can pass a narrow test.

## What to build

Once per UTC day the Patreon reconcile reads each member's pledge history and stores **Pledge event totals**: counts per day of pledge starts, cancel requests, upgrades, downgrades, and declined charges. The first read fills every past day that Patreon still has.

`npm run summary -- --kind weekly` prints the week's totals against the week before, and cancel requests per month. The owner sees churn in the week it starts, for members who never linked too. See "The history read", "Pledge event totals", and the weekly bullets of "Summaries" in the spec.

This ticket owns the client's history call and the read of the totals. Ticket 05 reuses that read.

## Acceptance criteria

- [ ] The Patreon client has one new call that reads the member list with each member's pledge history. It returns events only: a date, a type, and a payment status. It returns no member and no user.
- [ ] The hourly member read does not request the history.
- [ ] The history read runs after the first member read of a UTC day that sets the links, and not again that day after a success. A test runs the reconcile three times in one day and counts the calls.
- [ ] A failed history read logs, stores nothing, changes no link, and leaves the reconcile failure count as it was. The next reconcile run reads again.
- [ ] A webhook's member read starts no history read.
- [ ] The totals count, per UTC day: pledge starts, cancel requests (`pledge_delete`), upgrades, downgrades, and declined charges (a charge event with payment status `Declined`).
- [ ] Each read rewrites the counts for every day its events cover, today included. A test changes an event between two reads and reads the new count.
- [ ] A day with no event inside the covered range reads zero. A day before the first event reads null.
- [ ] Nothing is stored while `tier_history` is off.
- [ ] The first read on a server with no stored totals fills every past day. No import and no script exists for it.
- [ ] The weekly Summary has the week's totals and the totals of the week before, and cancel requests per month over the months the Summary already reports.
- [ ] The weekly JSON holds no Spend subject, account id, or username.
- [ ] The reconcile tests drive the fake Patreon client and read the weekly Summary. The real client's parsing of a history page is tested with a faked fetch.
- [ ] The glossary defines **Pledge event totals** and updates **Patreon reconcile**.
- [ ] The internal server doc describes the daily history read and what a failed one looks like in the log.
