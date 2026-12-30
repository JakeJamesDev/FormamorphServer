# Spec: Post Screening

Status: done
Status note: Closed 2026-12-30. Tickets 01–06, last landing 03548ff. The first close review found a gap, and ticket 06 fixed it; its smaller findings were fixed in 7a1256f and 687ade7. Review: spec text corrected, 1 gap deferred to Open Items. Gates green on 2026-12-30: 6,445 tests in 60.2 s. Tickets 01–02 deployed on 2026-12-30 (06a34f1); 03–06 not deployed.
Spec session: post-screening — spec

Server work only. Uses the Discord bot words of GLOSSARY.md: **Post screening**, **Bot core**, **Worth-answering check**, **Metered call**, **Call to the bot**, **Held thread**, **Saved answer**, **Staff post**, **Rewrite**, **Past answer**, **Player note**, **Image read** and **Transcription**. "The user" is the operator's account, as in the glossary. "HB-Q" names a ruling of the Discord Help Bot spec. Comes from the 2026-12-29 architecture review, candidate 1.

## Problem Statement

The user can fix a player's problem in a help thread, and Morphie can then save an answer without that fix in it.

It happens like this:

1. The user calls Morphie in the thread, and that post holds the fix.
2. The check of that post fails once, or marks it explicit.
3. The asker presses Mark solved.
4. The summary does not see the user's post. The Saved answer still goes in use at once, because the thread holds a post of the user.
5. Other players can get that answer.

This was reproduced on 2026-12-29. The same happens without the press when the asker says that it works. With neither, no answer is saved and the fix is lost.

The cause is that about ten places decide what a model may read, and they disagree:

| Reader | The user's post, check failed | The user's post, explicit | A player's post, check failed |
|---|---|---|---|
| Channel discussion | Shown | Shown | Hidden |
| Answer | Hidden for good | Hidden | Hidden for good |
| Summary | Hidden for good | Hidden | 3 hourly tries per thread |
| Player note | Shown | Shown | One try each time a note is written |
| Pair | Never checked | Never checked | One try at start, each hour, after each channel message of the user and after each logged edit, with no limit |

- An explicit post of the user reaches the note. HB-Q45 says that no explicit message does.
- A pair's question that never passes its check is billed at least every hour, forever.
- The user's plain posts are never checked and always shown. Only their Calls to the bot are checked, so the same words can be shown or hidden.

## Solution

One module, **Post screening**, decides what a model may read of a #help post. It also runs the checks that the decision needs. Every reader asks it.

| Post | Failed check | Explicit | No check yet |
|---|---|---|---|
| The user's | Read | Hidden | Read |
| A player's | Checked again, up to 3 billed failures, then hidden | Hidden | Checked first. A reader that runs no checks hides it, except the check's own context and the guide search |
| Morphie's | Read | Read | Read |

- A Saved answer goes in use without the user's ✅ only when the summary read a post of theirs and left out none. Otherwise it is a draft.
- The Staff post of such a draft says why a post of the user was left out.
- When the user edits a post that was left out, Morphie writes the answer again.

The fix for the lost answer ships first, on its own. The module follows.

## User Stories

1. As the user, I want my fix to reach the summary when its check fails, so that the Saved answer holds the fix.
2. As the user, I want my fix to reach later answers in the thread when its check fails, so that Morphie does not contradict me.
3. As the user, I want a Saved answer that was written without my post to be a draft, so that nothing goes in use in my name by mistake. This holds also when it read another post of mine.
4. As the user, I want to approve such a draft with ✅ on its Staff post, so that a good answer can still go in use.
5. As the user, I want the Staff post to say that a post of mine was left out as explicit, so that I know why the fix is missing.
6. As the user, I want an explicit post of mine kept from every model, the note included, so that one rule holds for everyone.
7. As the user, I want an explicit image in my post left out and my typed text kept, so that a wrong image verdict does not hide my fix.
8. As the user, I want a call with an explicit image to still get the decline, so that I know that Morphie did not read it.
9. As the user, I want my plain posts to stay unchecked, so that they cost nothing and are always read.
10. As the user, I want my hidden post to still hold the thread, so that Morphie does not talk over me.
11. As the user, I want an answer that I approved to become a draft when my newer post was left out, so that I review the text again.
12. As the user, I want a pair's question dropped after 3 billed checks with no verdict, so that one message cannot cost money forever.
13. As the user, I want my reply to stay searchable when its question is dropped, so that my answer still helps players.
14. As the user, I want an API outage to cost no tries, so that a good question is not dropped for a reason that has nothing to do with it.
15. As the user, I want a list of the answers in use that cite no post of mine, so that I can reject the wrong ones.
16. As a player, I want my post checked again when the next answer needs it, so that one failed check does not hide my details for the whole conversation.
17. As a player, I want an edit of my post to start its count again, so that new text gets a fair check.
18. As a player, I want an answer that holds the user's real fix, so that a Past answer helps me.
19. As the asker, I want Mark solved to work as before, so that I need to learn nothing new.
20. As a player whose post was marked explicit, I want it kept from every other model, so that HB-Q45 still holds.
21. As a player, I want my note written without waiting for a post that no check could read, so that the note is not lost.
22. As a player, I want a post that only an outage left unchecked to be in the summary, so that the Saved answer is complete.
23. As a maintainer, I want one module to decide what a model may read, so that a rule change touches one file.
24. As a maintainer, I want one count of failed checks per post, so that I don't have to know four retry rules.
25. As a maintainer, I want readers to pass posts and get back what the model may see, so that no reader tests a verdict itself.
26. As a maintainer, I want the module to hold the role names, so that `player`, `asker` and `member` cannot be mixed up.
27. As a maintainer, I want the queries to return the stored verdict of every row, so that a hidden verdict cannot pass as "no check yet".
28. As a maintainer, I want an explicit verdict to go only when an edit changes the post, so that a later clean check of the text cannot undo an explicit image.
29. As a test author, I want a table of role, verdict and count, so that one row names one rule.
30. As a test author, I want one fake check and the scratch database, so that a rule test does not run the whole bot.
31. As a test author, I want Bot core tests for each reader, so that the wiring stays covered.
32. As the user, I want the Staff post to say that an image post of mine was not read, so that I know why the answer is a draft.
33. As the user, I want an edit of my left-out post to start a new text, so that the draft can hold my fix.
34. As the user, I want a rejected answer to stay out of use when my correction was left out, so that a wrong answer does not come back.
35. As the asker, I want to press Mark solved again without harm, so that my presses do not use up the checks of a post.

## Implementation Decisions

### Step 1: the small fix

No new module and no schema change.

- A failed check never hides a post of the user from an answer or a summary.
- A Saved answer goes in use without the user's decision only when the summary read a post of the user and left out none. The post it read must be newer than the last edit of a source by a player, as today.
- "Read" means that the text sent to the model held typed text of the post, beyond a mention of the bot, or a reading of one of its images. The model does not have to cite it.
- "Left out" means that the post holds text or an image, and the summary read nothing of it. It is explicit, or it is only images that were not read. A post older than the newest 100 is not left out.
- A post with no text and no image, such as a sticker or a bare mention of the bot, counts for nothing in this rule. It is also no new post after the user's ✅, so it starts no summary of an approved answer. After a rejection it still reopens the answer, as today.
- While the user's ✅ stands, only their posts after it can count as left out.
- Otherwise a solved thread gives a draft. The other rules for drafts, holds, Rewrites and rejections stay.
- An answer in use, also an approved one, becomes a draft when a post of the user was left out. This holds at every end of a summary without new text: no text in the output, the give-up after three unusable outputs, and no post to read. A summary that only waits changes nothing.
- The same ends turn a prior state of "in use" into "draft" when a post of the user was left out. So Mark solved cannot bring the old text back in use. A rejected answer keeps its state and its prior state.
- The user can take back their rejection by marking the thread solved, with the button or with their ✅ in the thread. The answer then returns to its state from before, as today, unless a post of the user was left out. In that case it becomes a draft with no ✅ that stands. The summary that follows gives a draft too while a post is still left out. When it reads the images of that post and leaves out nothing, the usual rule puts the new text in use, without the user's ✅. This holds also when a summary ran between that post and the press.
- For this rule, a post counts when it came after the rejection. One from before it counts when neither a judgment nor the user's ✅ had covered it. A readable correction beside it changes nothing: the answer is still a draft.
- The rejection itself settles the posts from before it. When one was left out by then, the prior state is "draft", also after that post is deleted. No later summary changes the prior state for this rule, because the posts after the rejection are read from the stored rows at the press.
- Known limit: a post from before the rejection whose check ends only after it does not count.
- Known limit: the press does not wait for a check that still runs. When the user presses within those seconds and the check then marks the correction explicit, the approval has returned and covers that post. So the old answer, or a new text without the correction, can be in use with no line.
- The user's ✅ on the Staff post is their decision on the text it shows, so it still puts the answer in use.
- A Rewrite also makes an answer in use a draft when a post of the user was left out. It does not do so only because it read no post of theirs. A Rewrite that gives up deletes the answer, as today.

### Step 2: the module

- Post screening sits beside the Bot core, which creates it once. It gets the settings reader, the one-post check and the meter's probe.
- It is the only place that tests a stored verdict or writes one.
- It owns the role names of a post: the user, a player (asker or member) and Morphie.

It answers two kinds of question:

| Ask | Used by | Runs checks |
|---|---|---|
| What may a model see of these posts now? | The check's context, the guide search, the channel discussion, the pair search | No |
| Check what needs a check, then say what a model may see | The answer, an ignored player's posts before their call, the summary, the note, the pair recheck | Yes |

- The second ask also says if it finished, if a post is still open (a later try may pass), or if the meter refused.
- Each ask checks one post at most once.
- After a check, it reads the row again. A post that was edited or deleted meanwhile follows its new row.
- A summary is not stored when a post it read is explicit by then. The first hourly run at least one hour after that summary call writes it again.
- Known limit: a live check can find a post of the user explicit after the summary is stored. The stored answer then stays until the next judgment, as before this spec.
- Post screening also takes the verdict of the live check, an explicit image, an edit and a new Transcription. So it stays the only writer of a verdict.
- A check has one of four results: a verdict, no usable verdict (billed), an API error, or a refusal by the meter.
- It makes no Image read. The caller reads the images first, as today.
- The caller decides what to do with an open post:

| Reader | A post is still open |
|---|---|
| Answer | Goes on without it |
| Note | Goes on without it, as today |
| Summary | Waits for the next hourly run |
| Pair | The pair stays out of searches until the next run |

- A player's post that is edited after its check, while the same summary still checks another post, is open again. So the summary waits.
- An open post also marks the summary as tried. So another press of Mark solved checks nothing, and only the hourly run tries again.
- The ask with no checks has two forms. The check's own context and the guide search can hold posts that no check has read, as HB-Q46 says. The channel discussion and the pair search hide a player's post of this kind.
- Neither form holds a failed or an explicit post of a player, or an explicit post of the user.
- The channel discussion shows clean posts of players, and posts of the user that are not explicit. It runs no checks, as today.
- The queries that return an empty verdict for the user's rows return the stored one.
- The check, the guide search and the answer share one list of earlier posts. The first two take the ask with no checks, and the answer takes the other.
- An open post keeps its place among the newest 20 of a thread, or 10 of the channel. One that is given up or explicit takes none.
- In a summary, a player's post that is given up or explicit takes no place among the newest 100. An explicit post of the user keeps its place, so the in-use rule stays.
- A summary makes no Image read for a post that is given up or explicit, also not for an explicit one of the user. No model would get the reading.
- A Rewrite whose posts are all given up or explicit has nothing to write from, so it deletes the answer, as today. While one post is open, it waits and the answer stays.
- In a note, a post that is given up or explicit takes no place among the newest 40, also not an explicit one of the user. An open post keeps its place. When a check frees a place, the note runs no second round of checks.
- A note gets the content and the Transcription that Post screening gives, so a text post says that its images were not read. A post that is only images with no reading stays out of a note and takes no place, as today, because it tells the note nothing.
- A note reads the user's reply to a player's explicit or given-up post, as the answer and the summary do. The verdict of a post counts for that post only.
- The checks for an answer run at the same time, as today.

### The count

- A new column on the help log holds the number of failed checks of a post. It starts at 0, also for rows that exist. Old failed posts can therefore get up to 3 more checks.
- A check counts as failed when it was billed and gave no usable verdict: a refusal, a cut-off output or a missing field.
- An API error is no failed check. It stores no verdict and changes no count. A refused call is also none, as today.
- Known limit: an API error that one post causes every time never counts. Its summary waits until that post is edited, deleted or expired. The log shows the error at each try. If the log shows such a post, this rule needs a new ruling.
- A post is given up when its verdict is failed and its count is 3 or more. No reader checks it again, and every reader leaves it out.
- An edit that changes the text or the readings, or removes the last image, clears a clean or a failed verdict, and the count. So does a new Transcription. "Explicit" says when an explicit verdict goes.
- Two checks of one post can run at the same time. A usable verdict wins over a failed one in any order, and explicit wins over clean.
- A result counts only when the row still has the text and the readings that the check read. A failure of the old text adds nothing to the new count.
- A player's post with nothing to check, such as images that no read stored, needs no check. It keeps its place, and the models see only that its images were not read.
- All readers share the count. A post that failed in the live check has 2 tries left.
- The thread's own count of failed screens stays for failed Image reads only.
- Known limit: an outage of the whole API uses up the thread's three Image read tries. The summary then waits for the checks, and goes on with those images as not read.
- A pair's question that is given up leaves its pair, as an explicit one does. The user's reply stays. A later edit does not bring the question back.
- The user can reply to a question that is given up already. The reply makes a pair, and the next run of any kind drops the question with no check. When the question has an image that no read stored, the pair reads it first. A new Transcription starts the count again, so that question gets a check. A reply to an explicit question makes no pair, as today.
- The pair recheck also runs after the user's channel messages and after edits. Those runs check only a question with no verdict. A question whose check failed waits for the start or the hourly run.

### Explicit

- An explicit verdict stays until an edit changes the text or removes the last image. The removal of one of two images keeps it, also when the check judged a reading of that image. A check of the text alone never replaces it. This ends the known limit of the Discord Bot Images spec, where the mark stayed after the images were removed.
- An explicit image in a post of the user marks nothing on the row. The image counts as not read, and the text stays. This is the rule of a plain reply today, and it now covers a Call to the bot.
- A Call to the bot with an explicit image, or with explicit text, still gets the decline. An explicit image in a player's call still marks the post explicit.
- A message can become explicit while its own check runs, through another Image read. Then it gets the decline and not an answer.
- An explicit post of the user still counts as their post for the Held thread, for a reopened rejection and for when a thread is due. Its text is hidden from models, and a Saved answer counts it as left out. Nothing else changes.

### The Staff post

- A draft shows one more line when its thread holds an explicit post of the user: `⚠️ A post of yours was left out: the check marked it explicit.`
- A draft shows another line when its thread holds a post of the user that is only images, and none was read: `⚠️ An image post of yours was left out: its images were not read.`
- The lines show only under the draft line. A post that shows "Being rewritten" has neither, and they come back with the new text if they still apply.
- An answer that was approved and became a draft has no ✅ that stands. So posts of the user from before that ✅ count again, for the lines and for the edit rule.
- Both lines come from the stored rows at each sync, so they need no column. A line goes when the user decides, or when the post is deleted.
- When the user edits a post that was left out and the thread has a Saved answer, a Rewrite starts, as for an edited source. The new text can then hold the fix. An edit of a post that no judgment has covered yet starts no Rewrite, because the next judgment reads it. A draft stays a draft until the user's ✅.
- The texts go in the bot texts document with the other staff lines.
- A post that is being rewritten after an edit says `✏️ **Being rewritten.** Someone edited a message in its thread.` A left-out post is no message the answer came from, so the text names the thread.

### Old answers

- After step 1 is deployed, the maintainer lists Saved answers that the user did not decide on. The query is read-only. It takes the ones in use, and the drafts that Mark solved would put back in use.
- It lists one when it cites no post of the user, or when its thread holds a post of theirs whose check failed or found it explicit.
- The list can hold good answers, because a summary can read a post and not cite it. The user rejects the wrong ones on their Staff posts.
- The list goes to the user in chat. It never goes in the repo.

### Deploy

- The small fix and the Staff post work add no column. They deploy together, and only the bot restarts.
- The module adds a column, so the API deploys with the bot.

### Docs

- `docs-internal/server.md`: the rules for what a summary reads, when it goes on, and when a new post of the user puts an answer in use.
- GLOSSARY.md: **Saved answer** (when it goes in use) with step 1. **Post screening** is there already, and loses its "not built" note with step 2.
- The comment on `screen_tries` in `src/schema/tables.js`: it counts failed Image reads only. With step 2.

### Suggested order

1. The small fix, with its tests and the query for the old answers.
2. The Staff post lines, and the Rewrite after an edit of a left-out post. Then deploy, and list the old answers.
3. Post screening with the count and the rules for explicit posts and images. The live check, the guide search and the answer use it.
4. The summary uses it.
5. The note, the pair recheck, the pair search and the channel discussion use it. The code outside the module that tests a stored verdict goes.

## Testing Decisions

A good test asserts what a caller sees: what Post screening returns, or the rows, posts and model requests of the Bot core. It never asserts which helper ran.

- **Two seams**, agreed with the user. Post screening's own interface, and the existing Bot core seam. The new fakes are the one-post check and the meter's probe.
- **A table at Post screening.** The scratch database, with no fake Discord. Rows for each role (user, asker, member, Morphie) against each verdict (none, clean, explicit, failed at 0, failed at 1, failed at 3), for both asks.
- **Count rows.** A billed failure adds 1. An API error adds none. A refused call adds none. An edit resets. A new Transcription resets. Two readers share one count.
- **Race rows.** An edit or a delete during the check. A clean text check after an explicit image. An explicit verdict that comes while a summary runs.
- **Bot core tests for the defect.** The user calls with a fix, the check fails, the asker presses Mark solved: the summary holds the fix, and the answer is in use. The same with an explicit verdict: the answer is a draft. From the second step of the order, its Staff post has the line.
- **The defect without a press.** The asker says that it works, and the hourly run writes the answer.
- **Bot core tests for the in-use rule.** Each of these gives a draft:
  - A read post, then an explicit one.
  - An explicit post, then plain chat.
  - A post with only an unread image.
  - An explicit post after a rejection.
  - An explicit post after a ✅, also when the summary gives no text.
- **A sticker after a ✅** changes nothing.
- **An edit of a left-out post** gives a second summary that holds the new text, and the answer stays a draft.
- **Presses.** Mark solved pressed many times with an open post makes one check.
- **One Bot core test per reader** that proves it leaves out an explicit post of the user: answer, check context, summary, note and discussion.
- **Pair tests.** The third billed failure drops the question and keeps the reply. An outage of many hours drops nothing. A message of the user and an edit do not check a failed question again.
- **Existing tests stay green.** A test that needs an edit is a finding, and work stops until it is discussed. Expected edits: a test that counts an API error as a try of a check.
- **Mutation checks.** Break each cell of the role and verdict table once, and see a test go red. Do the same for the in-use rule.
- **Prior art.** The Bot admission tests show row-level tests on the scratch database. The Saved answer, memory, pair image and staff channel tests of the bot hold the Bot core cases.
- **Timing.** Each step reports the full suite time before and after.

## Out of Scope

- The retry rules of an Image read, and its owed mark.
- Checks of the user's plain posts.
- What the check decides about the current message: answer, hand-off, decline or silence. A call whose own check fails still gets no answer.
- Bot admission, the Limit slot and Reply delivery (candidate 2 of the review).
- Which Help thread a message belongs to. Two queries disagree about the user's channel replies from before a thread existed. It stays as it is.
- The transitions of a Saved answer, except the in-use rule.
- A text for players when a post of theirs is hidden.

## Further Notes

- The decisions are Q1 to Q11 of the 2026-12-29 grill, plus the seams.
- An adversarial review and a mediation of 2026-12-29 are folded in. The user then ruled on three points:
  - D1: no Saved answer goes in use on its own when a post of the user was left out.
  - D2: the Staff post also says when an image post of theirs was not read.
  - D3: an edit of a left-out post starts a Rewrite.
- The Discord Bot Threads spec says that a summary waits for failed checks "for up to three tries". This spec changes that. Only billed failures count, the count belongs to the post, and an outage is waited out. It also changes Q11 there, its state table, and "the result is in use" after a new post of the user. Now the post must be read, and none left out.
- That an explicit verdict cannot be replaced by a clean text check is no new ruling. It applies HB-Q45, which says that the mark lasts as long as the message. The review found a path in the running bot that breaks it. A text check still runs when an Image read marks the post explicit, and then stores its clean verdict over the mark.
- How often the defect happens in production is not known.

## Open Items

- 2026-12-30: A given-up question leaves its pair only at the next pair run. When a note or an answer makes the third failure, an edit before that run starts the count again, and the question stays, src/discordBot/core.js:356
