# 01: The first ask

Status: ready-for-human
Blocked by: None (can start immediately)
Recommended model: Claude Sonnet 5.5 (`claude-sonnet-5-5`)
Reasoning effort: medium
Model rationale: No named risk: a behavior-preserving move of the pre-model who-rules, with the existing Bot core tests and the new rows as the check. The spec settles every design choice.

## What to build

A new **Bot admission** module answers "may the bot answer this message, and on what terms?" before the models run. The Bot core creates it once and asks it in place of its own pre-model who-rules. Players and the user see the same bot as before.

See "The module", "Three asks" (the first row and the terms), "Reason codes" and "Behavior" in the spec. Those sections are the contract. The second ask, the 👎 ask and the conversation-helper facts belong to tickets 02 to 04.

## Acceptance criteria

- [x] Bot admission is created once by the Bot core with the settings reader, a reader of the bot's own mentions, and a reader of the waiting messages. (core.js, one `createBotAdmission` call)
- [x] The first ask returns a reason code, or an admission with the terms: role, called, earlier, discussion, pingPlayer, toScreen. (`discordBotAdmission.test.js`)
- [x] The Bot core's pre-model path asks Bot admission and no longer holds its own asker, Held thread, ignored, call or short-message checks. (diff of core.js; spec review)
- [x] Bot admission exports the call test and the short-message bar. The user's own messages path uses the call test, and routing uses the bar. No second copy of either stays in the Bot core. (`isCall` and `passesBar`; no copy left in core.js)
- [x] The Bot core screens `toScreen` and adds the clean messages to `earlier`, as today. (core.js `answerMessage`; `discordBot*` tests green)
- [x] The gate order of the spec's "Behavior" table holds for a message: the enabled switch, then the first ask, then the operating gates. (two order mutations went red)
- [x] A new table-driven Bot admission test covers every reason code of the first ask and every term, over the scratch database, with no fake model and no fake port. It includes the spec's three "Rows the terms need". (every code and term; 18 of 18 rule breaks went red)
- [x] Two new Bot core tests: a too-short message on a day over the ceiling starts no Bot ceiling pause and sends no alert; an ignored player over the limit gets no 🕒 and no reaction row. (`discordBotAdmissionOrder.test.js` (the limit emoji is ⏳, not 🕒))
- [x] No existing test file changes. A test that needs an edit to pass is reported to the spec session, and work stops until it is answered. (only two new test files)
- [x] The full suite time is reported before and after. (before 64.4 s (5651 tests), after 49.5 s (gate run))

## Landed

`waitingMessages` is passed at creation, but only the second ask (ticket 02) will read it. Bot admission also exports `isIgnored` for the post-model check until ticket 02.

**Not verified**

- Nothing.

**For you**

- Nothing: players see no change.
