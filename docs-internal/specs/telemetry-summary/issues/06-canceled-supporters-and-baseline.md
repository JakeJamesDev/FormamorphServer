# 06: Canceled supporters and baseline

Status: ready-for-agent
Blocked by: 04
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: high
Model rationale: High by rule: it has a `For you:` line, and a leak of identity in the entries is a miss the gates would not show.

## What to build

The weekly Summary lists each supporter who canceled in the week, under a label, with what that supporter met in Formamorph AI in the 14 days before. The same figures for the supporters who stayed are beside it as a baseline.

See "Canceled supporters", "Tenure range", "Use figures", "Limits of the figures", and "Baseline" in the spec. Read the first open item in the spec before you start.

## Acceptance criteria

- [ ] Each Spend subject whose week nets to `canceled` gets one entry, labeled `c1`, `c2`, and so on. `unlinked` subjects get none.
- [ ] An entry has the Tier it left and a tenure range: under 1 month, 1 to 3 months, 3 to 12 months, over 12 months, or unknown. The range comes from the pledge start on the Tier change row.
- [ ] An entry has, for the 14 days before the change: active days, turns, calls, failed calls per cause, refusals per Refusal code, first-token median, spend as a share of two weeks of the Tier's budget at today's setting, last active day, and last client version.
- [ ] Usage outside the 14 days is not counted. A test seeds usage on day 15 and on the day after the change.
- [ ] The budget share is null when the Tier has no budget set.
- [ ] Refusals stored with no Spend subject are not counted, and the Summary says that the refusal figures leave them out.
- [ ] An entry says when the linked account holds a live Grant.
- [ ] Usage per Spend subject for a period comes from a new bounded read.
- [ ] The baseline has the same figures as medians over the subjects that kept a Tier through the week and made at least one call in their 14 days. It has the count of those subjects and the count that made no call.
- [ ] The baseline excludes canceled and unlinked subjects.
- [ ] The Summary carries the count of canceled entries, so the report can say when there are fewer than 5.
- [ ] No account id, Patreon user ID, Spend subject, turn id, username, or date of a pledge appears anywhere in the JSON. A test searches the whole JSON for each seeded value.
- [ ] The tests drive the reconcile with an injected member list, seed usage through the test helpers, and check the weekly Summary.
- [ ] The internal server doc describes the entries, the baseline, and their limits.
- [ ] The privacy policy's AI assistant paragraph says that it also receives usage entries for single supporters, with no account, Patreon user id, or username. The ticket edits the text only and does not publish it.

For you: read the changed privacy policy paragraph before it is published.
For you: after the first real weekly report, judge whether an entry could point at a person you know. If it can, the tenure ranges or the Tier need to be wider.
