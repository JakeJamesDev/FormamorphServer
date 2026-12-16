# 03: The Player note and the summary

Status: ready-for-agent
Blocked by: 02
Recommended model: Claude Sonnet 5.5 (`claude-sonnet-5-5`)
Reasoning effort: medium
Model rationale: No named risk: two callers move to the meter that tickets 01 and 02 built and proved. The spec settles each refusal and probe role, and the existing note and summary tests check the result.

## What to build

The Player note and the Saved answer summary become metered calls. The `mayRead` callback and the summary's record callback go, so every Discord bot model call now goes through the meter. A refused summary counts no try and sets no retry time.

See the note keeper and summary rows of "Callers", "Probe roles" and "A refused call" in the spec.

## Acceptance criteria

- [ ] The Player note is a metered call with role `note` and a player subject whose work start is before the checks of unread posts.
- [ ] The note keeper's usage link goes to the meter. It keeps its own forgotten test for writing the note itself.
- [ ] The summary is a metered call with role `summary` and no subject. The Bot core's record callback for it is gone.
- [ ] The note keeper and the saved answers ask the probe with the roles of the spec's "Probe roles" table. The summary's probe stays before the steps that count a try.
- [ ] `mayRead` is gone, and nothing outside the meter calls `ceilingPaused`.
- [ ] A refused note writes no note and no usage row.
- [ ] A refused summary counts no try and sets no retry time, and the thread stays due or owed. (Bot core test that changes the setting after the probe)
- [ ] The summary's screening keeps the `gated` stop that ticket 01 added for a refused check. With `mayRead` gone, a test now tells that stop apart.
- [ ] All existing `discordBot*` test files stay green with no edit. A test that needs an edit is sent to the spec session, and work stops until it is answered.
- [ ] The full suite time is reported before and after.
