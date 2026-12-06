# 04: Daily history read and Pledge event totals

Status: ready-for-human
Blocked by: 01
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: high
Model rationale: High by rule: it adds a second read to the reconcile, which shares one in-flight read between the hourly run and the webhook, so it touches concurrency. A history read that counts as a reconcile failure, or runs every hour, can pass a narrow test.

## What to build

Once per UTC day the Patreon reconcile reads each member's pledge history and stores **Pledge event totals**: counts per day of pledge starts, cancel requests, upgrades, downgrades, and declined charges. The first read fills every past day that Patreon still has.

`npm run summary -- --kind weekly` prints the week's totals against the week before, and cancel requests per month. The owner sees churn in the week it starts, for members who never linked too. See "The history read", "Pledge event totals", and the weekly bullets of "Summaries" in the spec.

This ticket owns the client's history call and the read of the totals. Ticket 05 reuses that read.

## Acceptance criteria

- [x] The Patreon client has one new call that reads the member list with each member's pledge history. It returns events only: a date, a type, and a payment status. It returns no member and no user. Verified: `reads every page of the pledge history as events only, with no member and no user` (faked fetch).
- [x] The hourly member read does not request the history. Verified: `asks for no pledge history in the member read`.
- [x] The history read runs after the first member read of a UTC day that sets the links, and not again that day after a success. A test runs the reconcile three times in one day and counts the calls. Verified: `runs after the first member read of a UTC day, and not again that day`, plus the voided-read, joined-read, and midnight tests.
- [x] A failed history read logs, stores nothing, changes no link, and leaves the reconcile failure count as it was. The next reconcile run reads again. Verified: `logs a failed read, stores nothing, leaves the failure count, and reads again on the next run` and `changes no link when it fails`.
- [x] A webhook's member read starts no history read. Verified: `is not started by a webhook member read`.
- [x] The totals count, per UTC day: pledge starts, cancel requests (`pledge_delete`), upgrades, downgrades, and declined charges (a charge event with payment status `Declined`). Verified: `count each kind per UTC day, ...` (any type with `Declined` counts, ruling 8).
- [x] Each read rewrites the counts for every day its events cover, today included. A test changes an event between two reads and reads the new count. Verified: `rewrite every covered day on each read, today included`.
- [x] A day with no event inside the covered range reads zero. A day before the first event reads null. Verified: `count each kind per UTC day, ...` and `read null before the first event after Patreon drops the earliest one, ...`.
- [x] Nothing is stored while `tier_history` is off. Verified: `makes no request and stores nothing while tier_history is off` and the off-during-the-read test.
- [x] The first read on a server with no stored totals fills every past day. No import and no script exists for it. Verified: `fill every past day on the first read of a server with no stored totals`.
- [x] The weekly Summary has the week's totals and the totals of the week before, and cancel requests per month over the months the Summary already reports. Verified: the `the weekly Summary` tests, and `tests/summaryScript.test.js` through `npm run summary`.
- [x] The weekly JSON holds no Spend subject, account id, or username. Verified: `holds no account id, Patreon user ID, or username`. Pledge events carry no id from the client on.
- [x] The reconcile tests drive the fake Patreon client and read the weekly Summary. The real client's parsing of a history page is tested with a faked fetch. Verified: `tests/pledgeEventTotals.test.js` and `tests/patreonClient.test.js`. All 14 guards were mutated back one at a time; each turned its test red.
- [x] The glossary defines **Pledge event totals** and updates **Patreon reconcile**. Verified: `GLOSSARY.md` diff.
- [x] The internal server doc describes the daily history read and what a failed one looks like in the log. Verified: `docs-internal/server.md`, "The daily history read" and "Pledge event totals".

## Landed

**Not verified**: none of the criteria. The live Patreon history call was not made (the tests use the fake client and a faked fetch), so the real reply's size and `include=pledge_history` without `user` are unconfirmed until the first daily read in production.

**For you**:
- After the deploy, the first history read runs after the next hourly reconcile with `tier_history` on. Look for `Patreon history read failed:` in the `formamorph-api` journal; no line means it stored.
- `npm run summary -- --kind weekly` on the server: check that `pledgeEvents.months` shows cancel requests from before this feature.
- The weekly week entries also carry `coveredThrough`, the last covered day, beside the ruled `coveredFrom`. It shows a week whose last days no read covered yet.
- A read with no events, or one where Patreon dropped the earliest event, clears the stored days before the first event, so "a day before the first event reads null" holds after each read.
