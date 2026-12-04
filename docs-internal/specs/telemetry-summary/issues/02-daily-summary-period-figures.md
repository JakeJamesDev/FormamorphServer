# 02: Daily Summary: period figures

Status: ready-for-agent
Blocked by: 01
Recommended model: Claude Sonnet 5.5 (`claude-sonnet-5-5`)
Reasoning effort: medium
Model rationale: Medium ticket with a named in-repo example: the usage report's per-day reads and its tests. The tests check every number.

## What to build

`npm run summary -- --kind daily` prints the figures of one full UTC day beside the same weekday one week before. `--until <day>` picks an earlier day. The default is yesterday.

This ticket adds the period helpers, the Callout list, and the limits config that later tickets use. See "The Summary" and "Callouts" in the spec.

## Acceptance criteria

- [ ] The `daily` kind covers the end day, the same weekday one week before, and the 7-day mean.
- [ ] `--until <day>` sets the end day. Today, a future day, or a value that is not a UTC day prints the usage line and exits non-zero.
- [ ] Rows from today and from after the end day are never counted. A test seeds such rows and proves it.
- [ ] Sections: active installs; Formamorph AI calls, turns, accounts, recorded spend, and provider spend; failed calls and failure causes; refusals per Refusal code; whether a Pause started.
- [ ] Failed calls and failure causes per day come from a new bounded read. The Summary does not call the usage report builder.
- [ ] A day with no measurement is null and not zero. Active installs are null for days before counting began.
- [ ] The Callout limits and minimums are constants in one config module.
- [ ] Callouts `installs_drop`, `spend_near_ceiling`, `paused`, `spend_gap`, `failure_rate`, and `refusals_rise` follow the spec's table. Each has a code, the value, and the limit.
- [ ] Each of those Callouts has a test at its limit, a test below it, and a test under its minimum that raises nothing.
- [ ] `spend_near_ceiling` is listed with a null value when no daily ceiling is set.
- [ ] `spend_gap` compares the day before the end day.
- [ ] No account id, Spend subject, turn id, or username appears anywhere in the JSON.
- [ ] The internal server doc lists the daily sections, the Callouts, and where to change the limits.
