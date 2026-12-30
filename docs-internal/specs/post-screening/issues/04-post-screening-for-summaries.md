# 04: Use Post screening for summaries

Status: ready-for-human
Blocked by: 03
Recommended model: Claude Opus 5.6 (`claude-opus-5-6`)
Reasoning effort: high
Model rationale: Named risk: concurrency. Verdicts, edits and presses of Mark solved arrive while a summary runs.

## What to build

A summary gets its posts from Post screening. It waits while a player's post is open, also through an outage. It goes on without a post that is given up.

See the open-post table, the lines on late verdicts and repeated presses, and "The count" in the spec. The in-use rule of ticket 01 stays. Its test of the stored verdict moves into the module.

## Acceptance criteria

- [x] A player's post whose check fails by an API error for many hours holds the summary back. When the checks work again, the summary holds that post. ("holds a summary back through a long outage", judged and forced)
- [x] After the third billed failure of a post, the summary goes on without it. Failures from a live check or an answer count too. ("counts the failures of a live check and of an answer to the three")
- [x] The wait covers a Rewrite and a forced solve as well. (the forced case of the outage test, and "keeps the answer of a Rewrite while it is open")
- [x] Mark solved pressed many times with an open post makes one check. The next hourly run tries again. ("is checked once for many presses of Mark solved, and again by each hourly run")
- [x] A post becomes explicit while the summary that read it runs. The summary is not stored, and the next hourly run writes one without that post. (three tests: a live check of the user's post, a live Image read of a player's post, and a Rewrite)
- [x] A refused call writes nothing and uses no try, as today. (`discordBotMeteredNoteSummary.test.js`, unchanged, and "uses no try for an image read that failed just before a pause")
- [x] Failed Image reads keep their own three hourly tries per thread. The thread's count holds only those. ("leaves a failed image read its own three tries" and "has no image read more than three times while it is open")
- [x] No code of the summary or the Staff post tests a stored verdict itself. (a search of `savedAnswers.js`, `staffChannel.js` and the summary part of `conversations.js` finds none)
- [x] The cases of the in-use rule from ticket 01 pass unchanged. (no edit in them, and one more case, "gives a draft when an edit took the reading of its only image left")
- [x] `docs-internal/server.md` says when a summary waits and when it goes on. The comment on `screen_tries` in the schema says that it counts failed Image reads only. ("When a summary waits, and when it goes on" and `src/schema/tables.js`)

## Landed

**Not verified**

- Nothing ran against the real Discord or the real models. The tests use a fake of both.
- This repo has no mutation check. Hand-made faults were put in each guard of the summary, the posts it picks and the checks in turn. A test failed for each.

**For you**

- A long outage of the whole API also uses up the three Image read tries of a thread. The summary then waits for the checks, and goes on with "image not read". The ticket gives the reads three tries, so there is no fourth.
- A live check can find a post of the user explicit after the summary is stored. The stored answer then stays until the next judgment. The spec does not cover this, and it was so before.
- This ticket adds no column. The deploy still needs the API and the bot together, because of ticket 03.

**Changed tests**

- `discordBotSavedAnswers.test.js`, "holds no post that was edited after its check, while a later one was checked": the first run now writes no summary, and the next hourly run writes it. The ruling: an edited post is open again, so the summary waits. Its fake check now also finds the edited text explicit.

**Notes**

- When a check hides a post, an older one takes its place among the newest 100 in the same run.
- A Rewrite deletes its answer when all its posts are given up or explicit. While one is open, the answer stays.
- The two reviews found four faults, now fixed. An image-only post of the user could stop counting as left out. An open post removed the limit on Image reads. The newest 100 were picked before the checks. A pause during a check let presses use up the tries of a post.
- `npm test` took 60.5 s before this ticket and 62.3 s after it.
