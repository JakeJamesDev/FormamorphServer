# 05: Use Post screening for notes, pairs and the channel discussion

Status: ready-for-agent
Blocked by: 04
Recommended model: Claude Sonnet 5.6 (`claude-sonnet-5-6`)
Reasoning effort: medium
Model rationale: Default rule: it moves the last readers to a finished module with a settled table of rules. The gates and the module's tests check the result.

## What to build

The Player note, the pair recheck, the pair search and the channel discussion use Post screening. After this ticket, no code outside the module tests or writes a stored verdict.

See "Step 2: the module" and the pair lines of "The count" in the spec.

## Acceptance criteria

- [ ] An explicit post of the user is in neither a Player note nor the channel discussion. A post of theirs whose check failed is in both.
- [ ] A note goes on without a player's post that is still open, as today. It never holds a given-up or an explicit post.
- [ ] The third billed failure of a pair's question drops the question. The user's reply stays and a search finds it.
- [ ] An outage of many hours drops no question.
- [ ] A question whose check failed is checked again only at the start and by the hourly run. A channel message of the user or an edit checks only questions with no verdict.
- [ ] A later edit of a dropped question does not bring it back.
- [ ] A pair whose question is open stays out of searches until its check is clean.
- [ ] The channel discussion runs no checks.
- [ ] The queries return the stored verdict of the user's rows.
- [ ] One Bot core test per reader proves that it leaves out an explicit post of the user: answer, check context, summary, note and channel discussion.
- [ ] A search of the bot code finds no test and no write of a stored verdict outside the module and the storage functions it calls. The `## Landed` section names what the search covered.
- [ ] `docs-internal/server.md` describes the rules for notes, pairs and the channel discussion.
