# 03: The 👎 ask

Status: ready-for-agent
Blocked by: 02
Recommended model: Claude Sonnet 5.5 (`claude-sonnet-5-5`)
Reasoning effort: medium
Model rationale: No named risk: the 👎 hand-off's who-checks move behind the ask, while thread resolution and the turn order stay in the Bot core as they are.

## What to build

The asker's 👎 asks Bot admission whether it may call the user. The Held thread, Hand-off mark and asker rules for a 👎 then live in the same module as the rules for a message.

See "Three asks" (the 👎 row), "Reason codes" and "Behavior" (the 👎 order) in the spec.

## Acceptance criteria

- [ ] The 👎 ask takes the rating and its thread id, and returns `no_thread`, `not_asker`, `handed_off`, `held` or `rating_gone`, or go.
- [ ] The Bot core still resolves the 👎's thread before its turn and stops there when it has none. The ask runs inside the turn.
- [ ] The order holds: the 👎 ask, then the enabled switch, the admin pause and the Bot ceiling pause.
- [ ] The 👎 path holds no who-check of its own.
- [ ] New Bot admission rows cover each reason code of the 👎 ask and a go.
- [ ] No existing test file changes. A test that needs an edit to pass is reported to the spec session, and work stops until it is answered.
- [ ] The full suite time is reported before and after.
