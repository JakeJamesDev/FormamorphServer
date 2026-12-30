# Spec: Post Screening

Status: ready-for-agent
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

This was reproduced on 2026-12-29. Without the Mark solved press, no answer is saved and the fix is lost.

The cause is that about ten places decide what a model may read, and they disagree:

| Reader | The user's post, check failed | The user's post, explicit | A player's post, check failed |
|---|---|---|---|
| Channel discussion | Shown | Shown | Hidden |
| Answer | Hidden for good | Hidden | Hidden for good |
| Summary | Hidden for good | Hidden | 3 hourly tries per thread |
| Player note | Shown | Shown | One try each time a note is written |
| Pair | Never checked | Never checked | One try an hour, with no limit |

- An explicit post of the user reaches the note. HB-Q45 says that no explicit message does.
- A pair's question that never passes its check is billed every hour, forever.
- The user's plain posts are never checked and always shown. Only their Calls to the bot are checked, so the same words can be shown or hidden.

## Solution

One module, **Post screening**, decides what a model may read of a #help post. It also runs the checks that the decision needs. Every reader asks it.

| Post | Failed check | Explicit | No check yet |
|---|---|---|---|
| The user's | Read | Hidden | Read |
| A player's | Checked again, up to 3 billed failures, then hidden | Hidden | Checked first, or hidden if the reader runs no checks |
| Morphie's | Read | Read | Read |

- A Saved answer goes in use without the user's ✅ only when the summary read a post of theirs. Otherwise it is a draft.
- The Staff post of such a draft says when a post of the user was left out as explicit.

The fix for the lost answer ships first, on its own. The module follows.

## User Stories

1. As the user, I want my fix to reach the summary when its check fails, so that the Saved answer holds the fix.
2. As the user, I want my fix to reach later answers in the thread when its check fails, so that Morphie does not contradict me.
3. As the user, I want a Saved answer that was written without my post to be a draft, so that nothing goes in use in my name by mistake.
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

## Implementation Decisions

### Step 1: the small fix

No new module and no schema change.

- A failed check never hides a post of the user from an answer or a summary.
- A Saved answer goes in use without the user's decision only when the summary read a post of the user. The post must be newer than the last edit that started a Rewrite, as today.
- "Read" means that the post was in the text sent to the model. The model does not have to cite it.
- When no such post was read, a solved thread gives a draft. The other rules for drafts, holds and rejections stay.
- An answer that the user approved becomes a draft when a newer post of theirs was not read.

### Step 2: the module

- Post screening sits beside the Bot core, which creates it once. It gets the settings reader, the one-post check and the meter's probe.
- It is the only place that tests a stored verdict or writes one.
- It owns the role names of a post: the user, a player (asker or member) and Morphie.

It answers two kinds of question:

| Ask | Used by | Runs checks |
|---|---|---|
| What may a model see of these posts now? | The check's context, the channel discussion, the pair search | No |
| Check what needs a check, then say what a model may see | The answer, the summary, the note, the pair recheck | Yes |

- The second ask also says if it finished, if a post is still open (a later try may pass), or if the meter refused.
- Each ask checks one post at most once.
- After a check, it reads the row again. A post that was edited or deleted meanwhile follows its new row.
- The caller decides what to do with an open post:

| Reader | A post is still open |
|---|---|
| Answer | Goes on without it |
| Note | Goes on without it, as today |
| Summary | Waits for the next hourly run |
| Pair | The pair stays out of searches until the next run |

- The check's own context can hold posts that no check has read, as HB-Q46 says. It never holds a failed or an explicit post of a player, or an explicit post of the user.
- The channel discussion shows clean posts of players, and posts of the user that are not explicit. It runs no checks, as today.
- The queries that return an empty verdict for the user's rows return the stored one.

### The count

- A new column on the help log holds the number of failed checks of a post. It starts at 0, also for rows that exist. Old failed posts can therefore get up to 3 more checks.
- A check counts as failed when it was billed and gave no usable verdict: a refusal, a cut-off output or a missing field.
- An API error is no failed check. It stores no verdict and changes no count. A refused call is also none, as today.
- At 3 the post is given up. No reader checks it again, and every reader leaves it out.
- An edit that changes the text or the readings clears the verdict and the count. So does a new Transcription, unless the post is explicit.
- All readers share the count. A post that failed in the live check has 2 tries left.
- The thread's own count of failed screens stays for failed Image reads only.
- A pair's question that is given up leaves its pair, as an explicit one does. The user's reply stays. A later edit does not bring the question back.

### Explicit

- An explicit verdict stays until an edit changes the text or removes the images. A check of the text alone never replaces it.
- An explicit image in a post of the user marks nothing on the row. The image counts as not read, and the text stays. This is the rule of a plain reply today, and it now covers a Call to the bot.
- A Call to the bot with an explicit image, or with explicit text, still gets the decline.
- An explicit post of the user still counts as their post for the Held thread, for a reopened rejection and for when a thread is due. It hides text from models and changes nothing else.

### The Staff post

- A draft shows one more line when its thread holds an explicit post of the user: `⚠️ A post of yours was left out: the check marked it explicit.`
- The line comes from the stored rows at each sync, so it needs no column. It goes when the user decides, or when the post is edited or deleted.
- The text goes in the bot texts document with the other staff lines.

### Old answers

- After step 1 is deployed, the maintainer lists the Saved answers that are in use, that the user did not decide on, and that cite no post of the user. The query is read-only.
- The list can hold good answers, because a summary can read a post and not cite it. The user rejects the wrong ones on their Staff posts.
- The list goes to the user in chat. It never goes in the repo.

### Deploy

- Step 1 needs only the bot to restart.
- Step 2 adds a column, so the API deploys with the bot.

### Docs

- `docs-internal/server.md`: the rules for what a summary reads and when it goes on.
- GLOSSARY.md: **Saved answer** (when it goes in use) with step 1. **Post screening** is there already, and loses its "not built" note with step 2.

### Suggested order

1. The small fix, with its tests. Deploy, then the list of old answers.
2. Post screening with the count. The answer and the summary use it.
3. The note, the pair recheck, the channel discussion and the check's context use it. The old tests of the verdict go.
4. The Staff post line and the image rule for a call.

## Testing Decisions

A good test asserts what a caller sees: what Post screening returns, or the rows, posts and model requests of the Bot core. It never asserts which helper ran.

- **Two seams**, agreed with the user. Post screening's own interface, and the existing Bot core seam. The only new fake is the one-post check.
- **A table at Post screening.** The scratch database, with no fake Discord. Rows for each role (user, asker, member, Morphie) against each verdict (none, clean, explicit, failed at 1, failed at 3), for both asks.
- **Count rows.** A billed failure adds 1. An API error adds none. A refused call adds none. An edit resets. A new Transcription resets. Two readers share one count.
- **Race rows.** An edit or a delete during the check. A clean text check after an explicit image.
- **Bot core tests for the defect.** The user calls with a fix, the check fails, the asker presses Mark solved: the summary holds the fix, and the answer is in use. The same with an explicit verdict: the answer is a draft, and its Staff post has the line.
- **One Bot core test per reader** that proves it leaves out an explicit post of the user: answer, check context, summary, note and discussion.
- **Pair tests.** The third billed failure drops the question and keeps the reply. An outage of many hours drops nothing.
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
- The Discord Bot Threads spec says that a summary waits for failed checks "for up to three tries". This spec changes that. Only billed failures count, the count belongs to the post, and an outage is waited out.
- That an explicit verdict cannot be replaced by a clean text check is no new ruling. It applies HB-Q45, which says that the mark lasts as long as the message. The review found that the storage function can break it. No path in the running bot was shown to do so.
- How often the defect happens in production is not known.
