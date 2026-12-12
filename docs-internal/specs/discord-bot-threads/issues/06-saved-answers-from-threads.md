# 06: Saved Answers from Threads

Status: ready-for-human
Blocked by: 05
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: high
Spec: `docs-internal/specs/discord-bot-threads/spec.md` (Q4, Q10, Q11, Q16, Q19; sections "Solved and saved answers", "Search and ratings" and "Screening")

Model rationale: high by rule: new prompt text whose result is reused as fact, new tables, spend, and timing.

## What to build

The operator fixes a problem in a thread with a few plain messages. A day later Morphie marks it solved and can give that fix to the next player who asks.

- The hourly run judges each thread that is due, after 24 quiet hours. The spec's "Judging" says which ones. An operator's answer with no later objection counts as solved.
- Forcing solved (05) writes the answer at once and skips the judgment.
- The summary call reads the question and the newest 100 posts and returns the shape in the spec. The operator's word is final, and no member is named.
- Build the three states in the spec's table. Only "in use" is searchable. A thread with an operator post gives one in use. Any other thread gives a draft.
- Build what later posts do when the operator has not decided yet: the answer is written again, and an unsolved verdict makes it a draft.
- Marking solved again with nothing new costs no call. A thread gets at most one summary call an hour.
- The asker's reopening makes it a draft. The operator's reopening rejects it, and the asker cannot bring it back.
- A summary runs under the check's gates, and a gated or failed one waits.
- Posts that no check read are checked before a summary or a player note uses them. Since 02 a thread holds many of them, and a note reaches the answer model. A summary also reads the images that 02 marked as not read.
- Search covers pairs and saved answers in use. In a thread, an operator post and a 👍 no longer make a pair. Existing pairs stay.

The operator cannot approve a draft before 07. Deploy 06, 07 and 08 together.

Docs: the server doc describes the states and the hourly run. The privacy policy covers answers saved from threads and how long they stay.

## Acceptance criteria

- [x] Two plain operator messages become one answer in use, and a later similar question gets it in its answer request. Test: "becomes one answer in use from two plain messages, which the next player with the problem gets".
- [x] A thread where only the player posted a "fix" and pressed Mark solved gives a draft that no search returns. Test: "gives a draft no search returns when the player posts a fix and presses Mark solved".
- [x] A thread with no operator post, no 👍 and no forced solve is never judged. Test: "is never judged with no 👍 and no forced solve".
- [x] Nothing is written at 23 hours, and it is written at the first run after 24. A 👍 after the last judgment makes the thread due again. Test: "is judged at the first run after 24 quiet hours, and once; is due again after a 👍 that came later than the last judgment".
- [x] An operator fix with no reply from the asker is judged with the rule that it counts as solved. Test: "is judged by a rule that takes the answer as solved when the asker never came back".
- [x] Ten presses of Mark solved with no new posts make one model call. Test: "makes one model call for ten presses with no new post, and the last one counts".
- [x] A new post that ends in an unsolved verdict makes the answer a draft and removes her ✅. Test: "that ends in an unsolved verdict makes the answer a draft with its old text, and takes the ✅ off".
- [x] After the operator removes her ✅, the asker's Mark solved and later posts do not put the answer back in use. A new operator post does. Test: "by the user, who takes her ✅ off, rejects the answer for good until a new post of theirs".
- [x] A paused bot, a reached ceiling and a failed call each write nothing, and the next hourly run writes it. Test: "because … writes nothing, and the next hourly run writes it (three cases)".
- [x] An explicit post in the thread never reaches the summary call. Test: "holds no explicit post: not one found before, and not one no check had read".
- [x] An unchecked post that turns out to be explicit reaches no player note. Test: "checks the posts no check read, and leaves an explicit one out".
- [x] A screenshot in an unchecked post is read before the summary, and the summary request holds its transcription. Test: "holds the reading of a screenshot in an unchecked post, read first and then checked, and of the user's".
- [x] In a thread, neither an operator Reply nor a 👍 makes a pair. Existing pairs are still found. Tests: "makes no pair" cases in `tests/discordBotThreads.test.js`; "gets no pair from a 👍 on an answer to a later question in it"; "still finds a pair from before, beside a saved answer".

For you: In the testing setup, run the summary on two or three real threads and read the answers: do they hold the fix and leave out the questions?

## Landed

The spec session ruled on twelve intent questions for this ticket. The spec holds them. The code is in `src/discordBot/savedAnswers.js`, and the tests named above without a file are in `tests/discordBotSavedAnswers.test.js`. Beyond the list above:

- A 👍 is no proof of solved. It gives a draft with no ✅, and nothing when a later post says that the problem is still there. The summary call also returns `stillBroken` for this.
- The operator's first post during a running forced summary does not put that summary in use. Its text stays a draft, and the next judgment reads the post.
- A press, a rejection, an edit or a delete while a summary runs wins over its result.
- An image read and a check are retried apart from an unusable output. Each gets three tries.
- Mentions reach the summary as `@operator`, `@asker`, `@member` or `@role`, and are cut from what is saved.
- The player note follows a pause that starts during its checks.
- An inline answer to a thread's question now also counts as part of the thread's conversation, so its 👍 is not about a text she cannot see.
- Two rating tests are gone, because threads make no pairs: the operator's Reply to the line after a 👎, and that line in a 👍 pair. The line exists only in threads.
- The database gains two tables and nine columns, so the API and the bot deploy together.

Known limits:

- Nothing deletes, edits or expires a saved answer yet. Ticket 08 builds that, and the policy's 180 days are true only with it.
- The hourly run counts from the connect, so a restart moves it by up to an hour.
- An operator's image that the read finds explicit is read again at each summary of that thread.

**Not verified**

- Nothing ran against Discord or a real model. No test can say how good the summaries and the solved verdicts are.
- The hourly timer in `src/discordBot/gateway.js` did not run. The tests start at the event it sends.

**For you**

- In the testing setup, run the summary on two or three real threads and read the answers: do they hold the fix and leave out the questions?
- Deploy 06, 07 and 08 together, after you publish the privacy policy.
