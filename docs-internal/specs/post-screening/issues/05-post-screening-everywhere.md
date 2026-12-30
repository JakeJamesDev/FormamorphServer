# 05: Use Post screening for notes, pairs and the channel discussion

Status: ready-for-human
Blocked by: 04
Recommended model: Claude Sonnet 5.6 (`claude-sonnet-5-6`)
Reasoning effort: medium
Model rationale: Default rule: it moves the last readers to a finished module with a settled table of rules. The gates and the module's tests check the result.

## What to build

The Player note, the pair recheck, the pair search and the channel discussion use Post screening. After this ticket, no code outside the module tests or writes a stored verdict.

See "Step 2: the module" and the pair lines of "The count" in the spec.

## Acceptance criteria

- [x] An explicit post of the user is in neither a Player note nor the channel discussion. A post of theirs whose check failed is in both.
- [x] A note goes on without a player's post that is still open, as today. It never holds a given-up or an explicit post.
- [x] The third billed failure of a pair's question drops the question. The user's reply stays and a search finds it.
- [x] An outage of many hours drops no question.
- [x] A question whose check failed is checked again only at the start and by the hourly run. A channel message of the user or an edit checks only questions with no verdict.
- [x] A later edit of a dropped question does not bring it back.
- [x] A pair whose question is open stays out of searches until its check is clean.
- [x] The channel discussion runs no checks.
- [x] The queries return the stored verdict of the user's rows.
- [x] One Bot core test per reader proves that it leaves out an explicit post of the user: answer, check context, summary, note and channel discussion.
- [x] A search of the bot code finds no test and no write of a stored verdict outside the module and the storage functions it calls. The `## Landed` section names what the search covered.
- [x] `docs-internal/server.md` describes the rules for notes, pairs and the channel discussion.

## Landed

The Player note, the pair recheck, the pair search and the channel discussion use Post screening.

**Where each criterion is tested**

- Note and channel discussion: the "in the note and the channel discussion" group in `tests/discordBotMemory.test.js`. It also covers the stored verdict that the queries return.
- Pairs: the "in a past answer" group in the same file.
- Explicit post of the user, per reader: answer and check context in `tests/discordBotPostScreeningAnswers.test.js`, summary in `tests/discordBotSavedAnswers.test.js`, note and channel discussion in `tests/discordBotMemory.test.js`.

**Changed behavior that the ticket does not name**

- The note now takes its posts from the module, with their Transcription. A text post with an unread image carries the "not read" mark. The spec session ruled this during the build.
- A post that is only unread images stays out of the note, as before.

**Changed existing test**

- `tests/discordBotPostScreening.test.js`, "gives a post up at the third failure, for every reader of it": `screen(..., { inTurn: true })` replaces `checkOne`. No reader used `checkOne` any more, so the module dropped it. The spec session approved the edit.

**The verdict search**

It covered `src/discordBot`, `src/models/Discord*.js`, `src/schema` and `scripts`. Outside the module, the only writes are the `DiscordHelpLog` storage functions that the module calls, and the old migration `src/schema/steps/discordScreen.js`.

**Checks**

- Gates on the last commit before prepare: `npm test` passed in 50.4 s. Ticket 04 recorded 62.3 s after its change.
- Two reviewer agents read the change against the standards and the spec. Their findings are fixed.
- The repo has no mutation check. The new recheck-order and unread-image tests failed with the guarded code removed.

**Not verified**

- Nothing ran against production or the real model provider.
- `tests/hostedUsageReportRun.test.js`, "a stuck worker", failed once in an earlier full run. It passes alone and in the later runs. This ticket does not touch it.

**For you**

- Tickets 03 to 05 are not deployed.
