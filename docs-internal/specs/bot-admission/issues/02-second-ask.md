# 02: The second ask

Status: ready-for-human
Blocked by: 01
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: high
Model rationale: Named risk, concurrency: the second ask judges rows that change while the models run (a deletion, the user stepping in, a /forget-me, an /ignore-me), and a wrong read drops or posts a reply in a way the existing tests may not show.

## What to build

The admission from the first ask carries the second ask. After the models run, the Bot core asks it whether the reply still goes, in place of its own deleted, silence and ignored checks. A call stays a call even when the bot post it replied to is erased while the models run.

See "Three asks" (the second row and the bullets under the table) and "Reason codes" in the spec.

## Acceptance criteria

- [x] The second ask takes only the routed kind and the joined message ids. It needs no message, thread id or `called` from the caller. (`admitted.after(kind, joinIds)`; the closure keeps the event, thread id, `called` and user id of the first ask)
- [x] It uses the first ask's `called` for the held and hand-off rules, and reads the ignored rule fresh with a fresh call test. (rows "a call whose bot post was erased…" and "an ignored player whose call was a reply to an erased bot post…"; both mutations went red)
- [x] It returns `deleted`, `held`, `handed_off` or `ignored`, or go. `handed_off` comes only for an uncalled, non-answer kind. (`discordBotAdmissionAfter.test.js`; 13 of 13 rule breaks went red)
- [x] The held check reads the waiting messages through the injected reader. (row "waiting next message the user replied to", plus two filter rows)
- [x] The Bot core's post-model checks go through the second ask, still after the routing and still inside the Limit slot's release-or-settle. (core.js; dropping the call, moving it before routing, and a fixed kind each turned `discordBot*` tests red: 11, 8, 5)
- [x] Bot admission no longer exports `isIgnored`. Ticket 01 left it as a temporary export for the post-model ignored check. (admission.js return; no caller left)
- [x] New Bot admission rows make the first ask, change rows, then make the second ask, for each reason code of the second ask. One row deletes the bot post that a call replied to, and the call still goes. (`discordBotAdmissionAfter.test.js`)
- [x] No existing test file changes. A test that needs an edit to pass is reported to the spec session, and work stops until it is answered. (one new test file only)
- [x] The full suite time is reported before and after. (before 56.4 s (5683 tests), after 52.5 s (gate run))

## Landed

The new rows live in their own file, `discordBotAdmissionAfter.test.js`, because the first-ask file already existed. It copies a few fixture helpers from `discordBotAdmission.test.js`; ticket 05 can merge them. The coverage tool reports no rows for `admission.js` (loaded through `createRequire`), so the mutations stand in for a coverage number.

**Not verified**

- Nothing.

**For you**

- Nothing: players see no change.
