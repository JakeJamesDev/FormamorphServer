# 03: Build Post screening and use it for answers

Status: ready-for-agent
Blocked by: 02
Recommended model: Claude Opus 5.6 (`claude-opus-5-6`)
Reasoning effort: high
Model rationale: Named risks: a migration on the help log, and checks that run at the same time as edits, deletes and other checks.

## What to build

Post screening exists as one module. The live check, the guide search and the answer use it. A player's post whose check failed is checked again when the next answer needs it. After 3 billed failures it is given up.

See "Step 2: the module", "The count" and "Explicit" in the spec. This ticket builds:

- The module with both asks, its four check results, and its entry points for the live verdict, an explicit image, an edit and a new Transcription.
- The new count column, with its schema step.
- The rules for explicit posts and images, also for a Call to the bot.
- The shared list of earlier posts, and an ignored player's posts before their call.

The summary, the note, the pair recheck and the channel discussion keep their own rules until tickets 04 and 05. They must keep working with the new count and with an API error that stores no verdict.

## Acceptance criteria

- [ ] A table of tests at the module covers each role (user, asker, member, Morphie) against each verdict (none, clean, explicit, failed at 0, 1 and 3), for both asks. It uses the scratch database, a fake one-post check and a fake meter's probe.
- [ ] A billed check with no usable verdict adds 1 to the count. An API error stores no verdict and adds none. A refused call adds none.
- [ ] The third billed failure gives the post up, and no later answer checks it. A post with a count of 3 and no failed verdict is not given up.
- [ ] An edit of the text, a changed reading or the removal of the last image clears the verdict and the count. A new Transcription does too, unless the post is explicit. The removal of one of two images does not clear an explicit verdict.
- [ ] A clean check of the text never replaces an explicit verdict, also when the Image read marks the post while the check runs.
- [ ] A post that is edited or deleted during its check follows its new row.
- [ ] A player's post fails its check once. The next answer in the thread checks it again and reads it when it is clean. Neither the check's context nor the guide search holds it before that.
- [ ] An open post keeps its place among the newest 20 posts of a thread, or 10 of the channel. A post that is given up or explicit takes no place.
- [ ] The checks for one answer run at the same time.
- [ ] An ignored player's posts before their call go through the module, and only clean ones join the thread.
- [ ] A Call to the bot with an explicit image gets the decline. The row gets no explicit mark, and a later answer reads its typed text.
- [ ] The schema step runs on a database with failed rows from before it. Their count is 0, and an answer can check them again.
- [ ] The affected Discord bot tests pass with their expected results unchanged, or the `## Landed` section names each changed test and the ruling that changed it.
- [ ] GLOSSARY.md (**Post screening**) names the module and loses its "Not built yet" note. `docs-internal/server.md` describes the count, the four results and the rules for explicit posts.

For you: The deploy of this ticket needs the API and the bot together, because of the new column.
