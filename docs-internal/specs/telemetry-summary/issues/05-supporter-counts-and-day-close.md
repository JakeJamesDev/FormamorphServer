# 05: Supporter counts and Day Close

Status: ready-for-agent
Blocked by: 04
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: medium
Model rationale: Default model and effort. Month Close is the in-repo example for Day Close, but the shared member read has a void-and-reread path that needs care.

## What to build

The weekly Summary shows the supporters per Tier at the end of each week: Patreon members beside linked accounts. It also shows the Tier change counts per day for the weeks before the 30-day window.

See "Supporter totals" and "History" in the spec.

## Acceptance criteria

- [ ] Each member read that sets the links stores two counts per Tier for the current UTC day: members in the campaign member list, and linked accounts. The hourly reconcile and a webhook's read both store them.
- [ ] The last read of a day is the day's value.
- [ ] A read that fails, or that a later delivery voids, stores nothing. A day with no stored count is null in the Summary and not zero.
- [ ] Members count under mapped Tiers only.
- [ ] Nothing is stored while `tier_history` is off.
- [ ] Day Close runs in the retention sweep. It closes each past UTC day once, in order, and stores one `closed` row for the day.
- [ ] A closed day with no change shows zero. A day that was not recorded shows null.
- [ ] Day Close closes only days that began after `tier_history` was turned on. The day it was turned on is not closed.
- [ ] Day Close run twice gives the same totals. After several days with no run it closes each missed day.
- [ ] A day's counts use the net change per Spend subject for that day, with the cause of the day's last change. They are stored by kind, Tier before, and Tier after.
- [ ] The totals stay when the retention sweep deletes the Tier change rows behind them.
- [ ] The weekly Summary gives supporters per Tier at the end of both weeks, and a history of closed-day totals. The week's own Tier change counts still come from the rows, as ticket 04 built them.
- [ ] The tests drive the reconcile, the webhook, and the sweep, and check the weekly Summary and the sweep's return value. They do not read the new tables.
- [ ] The glossary defines **Supporter totals** and **Day Close**, and updates **Patreon reconcile**.
- [ ] The internal server doc describes the supporter counts and Day Close.
