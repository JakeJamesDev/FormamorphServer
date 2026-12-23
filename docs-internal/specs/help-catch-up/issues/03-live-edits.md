# 03: Live edits win

Status: ready-for-agent
Blocked by: 02
Recommended model: Claude Opus 5.6 (`claude-opus-5-6`)
Reasoning effort: high
Model rationale: Named risk, concurrency: an edit lands between the fetch of a page and its delivery, and a wrong order brings back text that a player removed.

## What to build

A player edits a post while the bot reads history. The log keeps the new text. The older text never reaches the core, so it can't come back or go to the AI provider.

The gateway tells Catch-up of each live edit. See the last rule of "What counts as new", "The module" and "Unchanged" in the spec.

## Acceptance criteria

- [ ] The adapter hands out copies of each page. Ticket 01 let it build each event at delivery, so that discord.js edits still showed.
- [ ] A logged post is edited live during a held page. After the read, the log holds the new text.
- [ ] A post that isn't logged yet is edited live during a held page. It is logged once, with the new text.
- [ ] In both cases, the core never sees the old text. The in-memory history hands out copies, as the adapter does.
- [ ] A post is edited twice during one read. The later edit wins.
- [ ] The history holds a newer edit than the last live edit. The history's text wins.
- [ ] A saved answer built on the edited post is handled once, by the live edit. The read doesn't clear it again.
- [ ] A live edit with no read running works as today. Catch-up keeps nothing of it after the reads end.
- [ ] A throwaway probe of the real gateway shows that a live edit reaches both the core and Catch-up.
