# 07: Weekly trends

Status: ready-for-agent
Blocked by: 02, 04
Recommended model: Claude Sonnet 5.5 (`claude-sonnet-5-5`)
Reasoning effort: medium
Model rationale: Medium ticket with named in-repo examples: ticket 02's period reads and the usage report's per-Tier and funnel reads. The tests check every number.

## What to build

The weekly Summary gains the trend figures for the last 7 full days against the 7 before: active installs, Builds, the offer funnel, and Formamorph AI use per Tier. With tickets 05 and 06 the weekly report is complete.

See "The Summary", "Callouts", and "Scheduled tasks" in the spec.

## Acceptance criteria

- [ ] Active installs: mean DAU for both weeks, and MAU for the current and the earlier calendar months.
- [ ] Builds: active installs per platform and version for both weeks.
- [ ] Funnel: the count per step and source for both weeks, from a new bounded read. There is no conversion ratio.
- [ ] Formamorph AI: spend, turns, and active accounts per Tier for both weeks, from a new bounded read. The current budget week is not used.
- [ ] Rows from today and from after the end day are never counted. `--until <day>` moves both weeks.
- [ ] A day with no measurement is null and not zero, and a week's mean uses only measured days.
- [ ] Callout `cancellations_rise` follows the spec's table: more than twice the week before, with at least 3 cancellations. It has a test at its limit, below it, and under its minimum.
- [ ] `cancellations_rise` is not raised when the earlier week has no recorded day.
- [ ] No account id, Spend subject, or username appears anywhere in the JSON.
- [ ] The tests seed a database through the test helpers and call the builder with a fixed clock.
- [ ] The internal server doc has the weekly task prompt. The prompt asks for a trend table, the Tier change counts, the canceled supporters beside the baseline, and at most three things to look at. It says that fewer than 5 canceled supporters are case notes and not statistics.
