# 02: Member status counts in the weekly Summary

Status: ready-for-human
Blocked by: 01
Recommended model: Claude Sonnet 5.5 (`claude-sonnet-5-5`)
Reasoning effort: medium
Model rationale: Sonnet by rule: it copies the weekly Summary's supporters section, which reads the last members and linked counts of each week, and the weekly trends tests check the whole result.

## What to build

`npm run summary -- --kind weekly` prints the Member status counts at the end of the week and at the end of the week before: pending cancels per Tier, declined, former, and free members. The owner sees the direction of each over a week.

It reads the counts that ticket 01 stores, through ticket 01's read. See the second bullet of "Summaries" in the spec.

## Acceptance criteria

- [x] The weekly Summary has the status counts of the last stored day of the week, and of the week before. `memberStatusWeekly.test.js`, "gives the status counts at the end of both weeks"; red when `lastCountsBetween` drops the status fields.
- [x] A week with no stored day has a null entry, never zeros. "reads null, never zeros"; a day stored before the status counts reads null fields.
- [x] The existing members and linked counts per Tier do not change. "keeps the members and linked counts"; `supporterTotals.test.js` still passes.
- [ ] The weekly JSON holds no Spend subject, account id, or username. The existing privacy test covers the new section. New test checks the `supporters` JSON for the Patreon id, account id, and username; the script privacy test seeds no Patreon data.
- [x] The tests seed the database, build the Summary, and read its JSON.
- [x] The internal server doc describes the new weekly figures. `docs-internal/server.md`, `supporters.week` table.

## Landed

**Not verified**
- Privacy test: the existing `summaryScript.test.js` privacy test seeds no supporter data, so it does not cover the new fields. My own test covers them instead.
- The full test gate failed twice on unrelated timing tests under load (`watermark`, `hiddenGems`, `supporterWorldImages`); a different one each run.

**For you**
- `history[].supporters` also gains the four status fields, because it shares the read. Say if the history weeks should stay as they were.
