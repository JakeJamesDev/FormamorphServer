# 04: The conversation helpers report facts

Status: ready-for-agent
Blocked by: 03
Recommended model: Claude Sonnet 5.5 (`claude-sonnet-5-5`)
Reasoning effort: medium
Model rationale: No named risk: the channel run swaps its held flag for two facts, and Bot admission decides held from them. The rows from tickets 01 and 02 check the result.

## What to build

The conversation helpers make no held decision. The channel run reports "the user is in this run" and "the message replies to the user", and Bot admission decides held. The Held thread test moves into Bot admission. No run-building code is copied.

See "What moves, what stays" in the spec.

## Acceptance criteria

- [ ] The channel run returns the two facts in place of its `held` flag. It still returns null for a run that starts fresh, and still builds `earlier` as today.
- [ ] Bot admission decides held from the two facts, for the first ask and the second.
- [ ] The Held thread test lives in Bot admission, and no other module exports it.
- [ ] The conversation helpers hold no stay-out decision.
- [ ] New Bot admission rows cover a reply to the user, a run the user is in, and a run the user is not in.
- [ ] No existing test file changes. A test that needs an edit to pass is reported to the spec session, and work stops until it is answered.
- [ ] The full suite time is reported before and after.
