# 06: Canceled supporters and baseline

Status: ready-for-human
Blocked by: 04
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: high
Model rationale: High by rule: it has a `For you:` line, and a leak of identity in the entries is a miss the gates would not show.

## What to build

The weekly Summary lists each supporter who canceled in the week, under a label, with what that supporter met in Formamorph AI in the 14 days before. The same figures for the supporters who stayed are beside it as a baseline.

See "Canceled supporters", "Tenure range", "Use figures", "Limits of the figures", and "Baseline" in the spec. Read the first open item in the spec before you start.

## Acceptance criteria

- [x] Each Spend subject whose week nets to `canceled` gets one entry, labeled `c1`, `c2`, and so on. `unlinked` subjects get none. Verified: `labels entries in the order of their change ... leaves out an unlink`.
- [x] An entry has the Tier it left and a tenure range: under 1 month, 1 to 3 months, 3 to 12 months, over 12 months, or unknown. The range comes from the pledge start on the Tier change row. Verified: `tier` (net) plus `tierAtCancel`, per the spec session's ruling; `names the net Tier and the Tier held at the cancel`, and `the tenure range` cases, month ends included.
- [x] An entry has, for the 14 days before the change: active days, turns, calls, failed calls per cause, refusals per Refusal code, first-token median, spend as a share of two weeks of the Tier's budget at today's setting, last active day, and last client version. Verified: `holds the 14 days of use before the change and none outside them`.
- [x] Usage outside the 14 days is not counted. A test seeds usage on day 15 and on the day after the change. Verified: the same test seeds day 15, the change day after the change, and the day after.
- [x] The budget share is null when the Tier has no budget set. Verified: a budget of 0 and an unset Tier both read null in the labels test.
- [x] Refusals stored with no Spend subject are not counted, and the Summary says that the refusal figures leave them out. Verified: the `refusalsWithoutSubject` count (spec ruling 8), asserted in the 14-days test.
- [x] An entry says when the linked account holds a live Grant. Verified: `says when the linked account holds a live Grant, and null once the link is gone`.
- [x] Usage per Spend subject for a period comes from a new bounded read. Verified: `HostedUsageReport.subjectUse(since, before, subjects)`.
- [x] The baseline has the same figures as medians over the subjects that kept a Tier through the week and made at least one call in their 14 days. It has the count of those subjects and the count that made no call. Verified: `takes medians over the subjects that kept a Tier and made a call ...`.
- [x] The baseline excludes canceled and unlinked subjects. Verified: the same test seeds a cancel, an unlink, a flap, and a mid-week link, each with heavy use.
- [x] The Summary carries the count of canceled entries, so the report can say when there are fewer than 5. Verified: the `count` field, asserted in the entry tests.
- [x] No account id, Patreon user ID, Spend subject, turn id, username, or date of a pledge appears anywhere in the JSON. A test searches the whole JSON for each seeded value. Verified: `holds no account id, Patreon user ID, username, turn id, pledge date, or time of day`, email included.
- [x] The tests drive the reconcile with an injected member list, seed usage through the test helpers, and check the weekly Summary. Verified: `tests/summaryCanceled.test.js`; `seedHostedCalls` gained `first_token_ms` and `client_version`.
- [x] The internal server doc describes the entries, the baseline, and their limits. Verified: `docs-internal/server.md`, "Canceled supporters".
- [x] The privacy policy's AI assistant paragraph says that it also receives usage entries for single supporters, with no account, Patreon user id, or username. The ticket edits the text only and does not publish it. Verified: `src/assets/policies/privacy-policy.md`; not published.

For you: read the changed privacy policy paragraph before it is published.
For you: after the first real weekly report, judge whether an entry could point at a person you know. If it can, the tenure ranges or the Tier need to be wider.

## Landed

**Not verified**

- None of the criteria. The spec's open item stays open: Patreon may end a Tier at the end of the paid month, so "14 days before the change" can end at the lapse. The server doc says so.

**For you**

- For you: read the changed privacy policy paragraph before it is published.
- For you: after the first real weekly report, judge whether an entry could point at a person you know. If it can, the tenure ranges or the Tier need to be wider.
