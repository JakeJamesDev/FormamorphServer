# 05: Supporter counts and Day Close

Status: ready-for-human
Blocked by: 04
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: medium
Model rationale: Default model and effort. Month Close is the in-repo example for Day Close, but the shared member read has a void-and-reread path that needs care.

## What to build

The weekly Summary shows the supporters per Tier at the end of each week: Patreon members beside linked accounts. It also shows the Tier change counts per day for the weeks before the 30-day window.

See "Supporter totals" and "History" in the spec.

## Acceptance criteria

- [x] Each member read that sets the links stores two counts per Tier for the current UTC day: members in the campaign member list, and linked accounts. The hourly reconcile and a webhook's read both store them. Verified: `stores members and linked accounts per Tier, under mapped Tiers only`, `stores counts from a webhook read`.
- [x] The last read of a day is the day's value. Verified: `keeps the last read of a day`.
- [x] A read that fails, or that a later delivery voids, stores nothing. A day with no stored count is null in the Summary and not zero. Verified: `stores nothing for a failed read…`, `stores nothing for a read that a later delivery voids`, `is null for a week with no stored count`.
- [x] Members count under mapped Tiers only. Verified: `stores members and linked accounts per Tier, under mapped Tiers only`.
- [x] Nothing is stored while `tier_history` is off. Verified: `stores nothing while tier_history is off`, and Day Close's `…closes nothing while tier_history is off`.
- [x] Day Close runs in the retention sweep. It closes each past UTC day once, in order, and stores one `closed` row for the day. Verified: `closes each past day once, in order, and not the day recording was turned on`.
- [x] A closed day with no change shows zero. A day that was not recorded shows null. Verified: the same test reads zero; `shows a week that was not recorded as null…`.
- [x] Day Close closes only days that began after `tier_history` was turned on. The day it was turned on is not closed. Verified: the same test, and `does not close the day it is turned on again`.
- [x] Day Close run twice gives the same totals. After several days with no run it closes each missed day. Verified: `closes each missed day after several days with no run, and gives the same totals run twice`.
- [x] A day's counts use the net change per Spend subject for that day, with the cause of the day's last change. They are stored by kind, Tier before, and Tier after. Verified: `counts the net change per subject per day, with the cause of the last change`.
- [x] The totals stay when the retention sweep deletes the Tier change rows behind them. Verified: `keeps the totals when the sweep deletes the Tier change rows behind them`.
- [x] The weekly Summary gives supporters per Tier at the end of both weeks, and a history of closed-day totals. The week's own Tier change counts still come from the rows, as ticket 04 built them. Verified: `gives the counts at the end of both weeks`, `lists 12 weeks before the two weeks…`; the week's counts tests in tierChanges.test.js are unchanged and green.
- [x] The tests drive the reconcile, the webhook, and the sweep, and check the weekly Summary and the sweep's return value. They do not read the new tables. Verified: supporterTotals.test.js reads only `buildSummary` and `sweepRetention`.
- [x] The glossary defines **Supporter totals** and **Day Close**, and updates **Patreon reconcile**. Verified: GLOSSARY.md rows added and Patreon reconcile updated.
- [x] The internal server doc describes the supporter counts and Day Close. Verified: docs-internal/server.md, the `weekly` kind section.

## Landed

**Not verified**

- None.

**For you**

- After the first real weekly report, check `supporters.week` members against linked per Tier with what Patreon shows. Where: the weekly Summary over SSH.
