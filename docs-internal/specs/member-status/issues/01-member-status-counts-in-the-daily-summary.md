# 01: Member status counts in the daily Summary

Status: ready-for-human
Blocked by: None (can start immediately)
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: medium
Model rationale: Medium by default: a clear-scope feature at two existing seams, and the reconcile and daily state tests check the whole result. No schema step and no stored personal data.

## What to build

The Patreon reconcile reads more of each member and derives a **Member status** for it. Each member read that sets the links stores the day's status counts in the **Supporter totals**. `npm run summary -- --kind daily` prints them in the Patreon section, each beside the same weekday last week.

This ticket owns three things that tickets 02, 03, and 04 reuse: the one function that derives the Member status, the `status` and `paidThrough` fields of a parsed member, and the read of a day's status counts. See "Member status", "The member read", "Supporter totals", and the first bullet of "Summaries" in the spec.

## Acceptance criteria

- [x] The member read requests the patron status, the last charge status, the next charge date, the next payment amount, and the gifted flag. It requests no lifetime or pledge amount. (patreonClient test reads `fields[member]`. The last charge status is not requested, per spec ruling 5.)
- [x] One function derives the Member status with the five rules of the spec, in their order. No other code repeats a rule. (`memberStatusOf` in src/utils/memberStatus.js; memberStatusCounts "count each Member status rule"; mutations of the declined and gifted rules go red.)
- [x] A parsed member has `status` and `paidThrough`. `paidThrough` is the next charge date for `pending_cancel` and null for every other status. (memberStatusCounts "give a pending cancel its next charge date", through `listMembers`.)
- [x] A gifted member with a next payment of 0 is `active`. (Same two tests; removing `!gifted` turns both red.)
- [x] The next payment amount is not stored and appears in no Summary. (memberStatusCounts "keep the next payment amount out"; `listMembers` drops the field.)
- [x] Each member read that sets the links stores, for its UTC day: `pending_cancel` members per Tier, and one count each of `declined`, `former`, and `free` members. A later read on the same day replaces them. (memberStatusCounts "count each Member status rule" and "keep the last read of a day".)
- [x] Nothing is stored while `tier_history` is off. A failed read stores nothing. (memberStatusCounts "store nothing for a failed read"; removing the `tier_history` guard turns it red.)
- [x] No Tier, entitlement, or `checked_at` differs from before this ticket for any member list. A test runs the same list through the reconcile and compares the links. (memberStatusCounts "change no Tier, entitlement, or checked_at".)
- [x] The daily Summary's Patreon section has the day's last counts: pending cancels per Tier, declined, free, and members and linked accounts per Tier, with the same-weekday comparison and the mean that the other daily figures use. (`patreon.supporters`, ruling 1; memberStatusCounts "read beside the same weekday last week".)
- [x] A count with no stored day is null, never zero. A server without Patreon set up keeps a null section. (memberStatusCounts "read null for a week with no stored count" and "read null status counts on a day stored before"; summaryDailyState "are null ... with no Patreon setup".)
- [x] The reconcile tests drive the fake Patreon client and read the Summary and the links. The real client's parsing of the new fields is tested with a faked fetch. (memberStatusCounts; patreonClient "reads every page of the member list".)
- [x] The privacy policy's daily counts sentence says the counts cover the whole member list and hold no id. (Read in the diff.)
- [x] The glossary defines **Member status** and **Paid-through date**, and updates **Supporter totals** and **Patreon reconcile**. (Read in the diff.)
- [x] The internal server doc describes the new daily figures. (Read in the diff.)

## Landed

**Not verified**

- None. Every criterion above has a test or a read of the diff.
- The spec's open point, that every `active_patron` with no charge is gifted, needs the live list. This ticket did not call it.

**For you**

- Read the new "daily counts" sentence of the privacy policy, under "Linking Patreon". It adds "of members by membership state, such as canceled or with a failed charge". Decide whether that wording and the counts start before a policy version ships.
- Run `npm run --silent summary -- --kind daily` the day after the deploy. Check `patreon.supporters.end` against the member counts that Patreon shows.
