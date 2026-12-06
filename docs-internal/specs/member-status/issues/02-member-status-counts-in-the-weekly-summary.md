# 02: Member status counts in the weekly Summary

Status: ready-for-agent
Blocked by: 01
Recommended model: Claude Sonnet 5.5 (`claude-sonnet-5-5`)
Reasoning effort: medium
Model rationale: Sonnet by rule: it copies the weekly Summary's supporters section, which reads the last members and linked counts of each week, and the weekly trends tests check the whole result.

## What to build

`npm run summary -- --kind weekly` prints the Member status counts at the end of the week and at the end of the week before: pending cancels per Tier, declined, former, and free members. The owner sees the direction of each over a week.

It reads the counts that ticket 01 stores, through ticket 01's read. See the second bullet of "Summaries" in the spec.

## Acceptance criteria

- [ ] The weekly Summary has the status counts of the last stored day of the week, and of the week before.
- [ ] A week with no stored day has a null entry, never zeros.
- [ ] The existing members and linked counts per Tier do not change.
- [ ] The weekly JSON holds no Spend subject, account id, or username. The existing privacy test covers the new section.
- [ ] The tests seed the database, build the Summary, and read its JSON.
- [ ] The internal server doc describes the new weekly figures.
