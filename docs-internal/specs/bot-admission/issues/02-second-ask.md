# 02: The second ask

Status: ready-for-agent
Blocked by: 01
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: high
Model rationale: Named risk, concurrency: the second ask judges rows that change while the models run (a deletion, the user stepping in, a /forget-me, an /ignore-me), and a wrong read drops or posts a reply in a way the existing tests may not show.

## What to build

The admission from the first ask carries the second ask. After the models run, the Bot core asks it whether the reply still goes, in place of its own deleted, silence and ignored checks. A call stays a call even when the bot post it replied to is erased while the models run.

See "Three asks" (the second row and the bullets under the table) and "Reason codes" in the spec.

## Acceptance criteria

- [ ] The second ask takes only the routed kind and the joined message ids. It needs no message, thread id or `called` from the caller.
- [ ] It uses the first ask's `called` for the held and hand-off rules, and reads the ignored rule fresh with a fresh call test.
- [ ] It returns `deleted`, `held`, `handed_off` or `ignored`, or go. `handed_off` comes only for an uncalled, non-answer kind.
- [ ] The held check reads the waiting messages through the injected reader.
- [ ] The Bot core's post-model checks go through the second ask, still after the routing and still inside the Limit slot's release-or-settle.
- [ ] New Bot admission rows make the first ask, change rows, then make the second ask, for each reason code of the second ask. One row deletes the bot post that a call replied to, and the call still goes.
- [ ] No existing test file changes. A test that needs an edit to pass is reported to the spec session, and work stops until it is answered.
- [ ] The full suite time is reported before and after.
