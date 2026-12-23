# 03: Live edits win

Status: ready-for-human
Blocked by: 02
Recommended model: Claude Opus 5.6 (`claude-opus-5-6`)
Reasoning effort: high
Model rationale: Named risk, concurrency: an edit lands between the fetch of a page and its delivery, and a wrong order brings back text that a player removed.

## What to build

A player edits a post while the bot reads history. The log keeps the new text. The older text never reaches the core, so it can't come back or go to the AI provider.

The gateway tells Catch-up of each live edit. See the last rule of "What counts as new", "The module" and "Unchanged" in the spec.

## Acceptance criteria

- [x] The adapter hands out copies of each page. Ticket 01 let it build each event at delivery, so that discord.js edits still showed. ✅ `historyChannel` in `gateway.js`. In a probe, discord.js took a live edit between two pages, and the copy from the first page kept its own text.
- [x] A logged post is edited live during a held page. After the read, the log holds the new text. ✅ `keeps its new text when it was logged`.
- [x] A post that isn't logged yet is edited live during a held page. It is logged once, with the new text. ✅ `is logged once after …, with its new text, when it was not logged yet`, for a fresh connect and a resume. Also `is logged after … with its new text when the edit came while the core took the post before it`.
- [x] In both cases, the core never sees the old text. The in-memory history hands out copies, as the adapter does. ✅ The same tests check each text that Catch-up gave the core.
- [x] A post is edited twice during one read. The later edit wins. ✅ `keeps the later text when it was edited twice, logged or not`.
- [x] The history holds a newer edit than the last live edit. The history's text wins. ✅ `gets the text of the history when that holds a newer edit, which a second drop hid, logged or not`.
- [x] A saved answer built on the edited post is handled once, by the live edit. The read doesn't clear it again. ✅ `clears the saved answer that was written from it once, so a text written after that stays`.
- [x] A live edit with no read running works as today. Catch-up keeps nothing of it after the reads end. ✅ `changes the log, and nothing when its post is not logged` and `is forgotten when it came …`, 2 cases.
- [x] A throwaway probe of the real gateway shows that a live edit reaches both the core and Catch-up. ✅ The probe ran `gateway.js` with the real discord.js 14.28.1 against a local stand-in for Discord. Without the report to Catch-up, the old text came back. Without the core's event, the core got no edit.

## Landed

- While a read runs, Catch-up keeps the newest live edit of each post. The later edit time wins when it hands the post over.
- A logged post gets no second edit from the read, because the core took the live one when it came.
- An edit that takes images off a missed post counts too. ✅ `is logged without the images that the edit took off`.
- The review found no wrong order of events. It asked for the test of an edit during the handover, which is in.
- `catchUp.js` has 100% line coverage. Of 15 bugs put back on purpose, 13 were caught. The other 2 change nothing: both sides of a tie hold the same edit, and JavaScript compares null as 0.

**Not verified**

- Nothing ran against the real Discord. The probe's Discord was a local stand-in.
- No test in the suite covers the copies or the edit report in `gateway.js`. Only the probe did.

**Seen, not changed**

- A resume can replay two edits of a post after a read already took the second one. The log then holds the first edit for a moment, until the second one is replayed. Both come from the gateway's live events, which the spec leaves as they are.

**For you**

- Nothing that only a player can judge. The check after the deploy in ticket 02 covers the reads.
