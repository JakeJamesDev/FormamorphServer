# 01: The first ask

Status: ready-for-agent
Blocked by: None (can start immediately)
Recommended model: Claude Sonnet 5.5 (`claude-sonnet-5-5`)
Reasoning effort: medium
Model rationale: No named risk: a behavior-preserving move of the pre-model who-rules, with the existing Bot core tests and the new rows as the check. The spec settles every design choice.

## What to build

A new **Bot admission** module answers "may the bot answer this message, and on what terms?" before the models run. The Bot core creates it once and asks it in place of its own pre-model who-rules. Players and the user see the same bot as before.

See "The module", "Three asks" (the first row and the terms), "Reason codes" and "Behavior" in the spec. Those sections are the contract. The second ask, the 👎 ask and the conversation-helper facts belong to tickets 02 to 04.

## Acceptance criteria

- [ ] Bot admission is created once by the Bot core with the settings reader, a reader of the bot's own mentions, and a reader of the waiting messages.
- [ ] The first ask returns a reason code, or an admission with the terms: role, called, earlier, discussion, pingPlayer, toScreen.
- [ ] The Bot core's pre-model path asks Bot admission and no longer holds its own asker, Held thread, ignored, call or short-message checks.
- [ ] Bot admission exports the call test and the short-message bar. The user's own messages path uses the call test, and routing uses the bar. No second copy of either stays in the Bot core.
- [ ] The Bot core screens `toScreen` and adds the clean messages to `earlier`, as today.
- [ ] The gate order of the spec's "Behavior" table holds for a message: the enabled switch, then the first ask, then the operating gates.
- [ ] A new table-driven Bot admission test covers every reason code of the first ask and every term, over the scratch database, with no fake model and no fake port. It includes the spec's three "Rows the terms need".
- [ ] Two new Bot core tests: a too-short message on a day over the ceiling starts no Bot ceiling pause and sends no alert; an ignored player over the limit gets no 🕒 and no reaction row.
- [ ] No existing test file changes. A test that needs an edit to pass is reported to the spec session, and work stops until it is answered.
- [ ] The full suite time is reported before and after.
