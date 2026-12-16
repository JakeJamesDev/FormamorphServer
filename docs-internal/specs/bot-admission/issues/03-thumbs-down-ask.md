# 03: The 👎 ask

Status: ready-for-human
Blocked by: 02
Recommended model: Claude Sonnet 5.5 (`claude-sonnet-5-5`)
Reasoning effort: medium
Model rationale: No named risk: the 👎 hand-off's who-checks move behind the ask, while thread resolution and the turn order stay in the Bot core as they are.

## What to build

The asker's 👎 asks Bot admission whether it may call the user. The Held thread, Hand-off mark and asker rules for a 👎 then live in the same module as the rules for a message.

See "Three asks" (the 👎 row), "Reason codes" and "Behavior" (the 👎 order) in the spec.

## Acceptance criteria

- [x] The 👎 ask takes the rating and its thread id, and returns `no_thread`, `not_asker`, `handed_off`, `held` or `rating_gone`, or go. (`askThumbsDown`; `discordBotAdmissionThumbsDown.test.js`)
- [x] The Bot core still resolves the 👎's thread before its turn and stops there when it has none. The ask runs inside the turn. (`callAfterMiss` diff)
- [x] The order holds: the 👎 ask, then the enabled switch, the admin pause and the Bot ceiling pause. (`callAfterMiss` diff)
- [x] The 👎 path holds no who-check of its own. (`callAfterMiss` diff; `isThreadHeld` import gone)
- [x] New Bot admission rows cover each reason code of the 👎 ask and a go. (each rule broken once turns its row red; removing the core's ask fails 12 `discordBotRatings` tests)
- [x] No existing test file changes. A test that needs an edit to pass is reported to the spec session, and work stops until it is answered. (diff adds one test file)
- [x] The full suite time is reported before and after. (before: 101s, 5 timeout or time-bound failures in 3 non-bot files under load; after: 63s, 5707 passed)

## Landed

**Not verified**

- None.

**For you**

- None. Discord behavior does not change.
