# Spec: Listing Publish

Status: done
Status note: Closed 2026-12-21. Tickets 01–03, last landing 841b880. Review clean; one test gap fixed in 75c9612. Gates green on 2026-12-21: 5,873 tests in 73.1 s. Deployed 2026-12-22 (`8375927`).
Spec session: listing-publish — spec

Uses the GLOSSARY.md words **Listing publish**, **Listing edit**, **Listing removal**, **Supporter-only**, **Pending listing** and **Auto-approval**. Comes from the 2026-12-21 architecture review, candidate 2. All of the work is on the server. The Formamorph client does not change.

## Problem Statement

A publish writes files, a row, Mark picks, required dependencies and compatible Worlds one after another. Nothing joins these steps. When a step fails, the earlier ones stay.

| What happens | What the author gets | What stays |
|---|---|---|
| A compatible World is deleted during the save | `500` | The listing, without its later parts. A retry makes a second listing. |
| Two publishes to one contest arrive together | Two `201` answers | Two entries, against the rule of one for each account |
| The content file can't be written | `500` | The new thumbnail file, with no listing |
| The reply can't be built | `500` | The complete listing. A retry makes a second one. |

Scratch tests on 2026-12-21 showed the first two. The other two come from reading the code.

A Supporter-only publish already joins its row, flag, schedule and pin in one transaction. A second copy of the file cleanup is in the Mascot script. Neither covers the Mark picks and links that follow the row.

The content checks have the same problem. The publish route and the update route each hold their own copy. Six of the nine commits that changed the publish route since October also changed the update route.

## Solution

**Part A.** One **Listing publish** module stores a new listing complete, or stores nothing. The publish route and the Mascot script both use it.

**Part B.** Publish and update share one set of content checks.

- A linked listing that is deleted during the save is left out. The publish succeeds.
- The contest rules are checked again when the listing is stored.
- After a listing is stored, no later problem tells the author that the publish failed.

## User Stories

1. As an author, I want a failed publish to leave no listing, so that a retry makes only one.
2. As an author, I want my publish to succeed when a compatible World is deleted during the upload, so that I don't upload again.
3. As an author, I want the same for a required dependency, so that both kinds of link follow one rule.
4. As an author, I want my other links kept when one is left out, so that I lose only the deleted one.
5. As an author, I want the reply to show the links that were stored, so that I see the real result.
6. As an author, I want a link that is already missing when I press Publish to be refused as today, so that I can correct it.
7. As an author, I want a success answer when my listing is stored, so that I don't publish it twice.
8. As an author, I want that answer to carry the listing's ID, update date and review state, so that the app links my local copy and tells me when it waits for review.
9. As an author, I want a refused thumbnail to answer as today and store nothing, so that I can choose another.
10. As an author, I want content past the size limit to answer as today and store nothing, so that I know what to change.
11. As an author, I want the same content rules on a publish and on an update, so that a file that one accepts isn't refused by the other.
12. As an author, I want an update that sends no content to skip the content checks, as today, so that I can change only a name.
13. As an author of a prompt, I want a publish to require models and an update to keep the stored ones, as today.
14. As an author of an Avatar, I want its license terms read from the file on both paths, as today, so that readers see the real terms.
15. As a contest entrant, I want one entry for each contest, also when I send two at once, so that the rule is fair.
16. As a contest entrant, I want the second publish refused with today's text, so that I know which entry I have.
17. As a contest entrant, I want a publish refused when the contest ends during the upload, so that I don't get a listing I only wanted in the contest.
18. As a contest judge, I want no late entry after the contest ends, so that the set of entries is fixed.
19. As an admin, I want a Supporter-only listing to be private from its first moment, as today, so that no reader sees it public.
20. As an admin, I want its schedule, end date and pin stored with it, as today, so that no half state exists.
21. As an admin, I want the Mascot script to give the same result as today, so that my steps don't change.
22. As a new author, I want my listing to wait for review as today, so that the queue works the same.
23. As staff, I want an **Auto-approval** logged only for a listing that was stored, so that the log counts real listings.
24. As staff, I want today's audit actions, actors and order, so that the log reads the same.
25. As staff, I want the publish Signal recorded only after the listing is stored, as today, so that a failed publish leaves no trace of one.
26. As a player, I want a listing to appear with its required dependencies, so that I never open one with missing parts.
27. As the owner, I want a failed publish to leave no file on disk, so that storage doesn't grow.
28. As the owner, I want a file that can't be cleaned up in the server log with its name, so that I can find it.
29. As the owner, I want a publish to wait while the Discord bot writes, so that it doesn't fail at once.
30. As a player with a released client, I want the same reply shapes and codes, so that the app works without an update.
31. As a maintainer, I want one place that stores a new listing, so that a new part joins the transaction by default.
32. As a maintainer, I want one place for content checks, so that a new rule reaches publish and update together.
33. As a test author, I want most tests to enter through the route, so that they check what the author gets.

## Implementation Decisions

### The module

A new **Listing publish** module has one asynchronous call. The caller has already checked permissions and content.

| It takes | It gives |
|---|---|
| The publishing account, the listing's fields, the thumbnail, the content, the parsed Mark picks, the required dependencies, the compatible Worlds, the contest, and the Supporter-only settings | The stored row and whether it was an **Auto-approval**, or a contest refusal |

It works in this order:

1. It creates the listing ID.
2. It saves the thumbnail, then the content. When no thumbnail was sent, it uses the kind's stand-in image, as today. It sets the placeholder flag from whether one was sent, only for the kinds that carry the flag today. A kind with no stand-in is refused as today. Supporter-only content goes straight to the private area.
3. It opens one transaction and stores everything else.
4. If anything fails or is refused, it deletes both files.

**The transaction**

- It takes the write lock at the start, because it reads before it writes. It then waits while the Discord bot writes. The in-memory test database can't show this, so no test guards it.
- It checks the contest rules again, before the first write.
- It decides between approved and waiting for review, as today. The rule doesn't change.
- It writes the row, the Supporter-only flag, schedule and pin, the Mark picks, the required dependencies and the compatible Worlds.
- Only a World stores Mark picks, as today.
- It reads the row that it returns after the last write, so the row shows the flag, the end date and the pin.
- It leaves out a link whose listing no longer exists. It uses the same rule and the same code as a Listing edit.
- It checks only that the linked listing exists. A listing that was hidden or changed during the save keeps its link, as in an edit.
- No `await` is inside it.

**File cleanup**

- It also covers a file that was only partly written. For content, the module uses the name it knows from the ID.
- The shared image save makes its own file name, so it deletes its own partial file when a write fails. Avatars, event posters and pending thumbnails get the same cleanup.
- A cleanup failure in the module is logged with the listing's ID and the file name. The shared image save logs the file name only. Neither replaces the original error.
- Cleanup uses the deletes that report a failure, as Listing removal does. A file that is already gone is not a failure.
- It deletes only files that this call wrote. It never touches a file after the commit.

The module that now creates a Supporter-only listing is deleted. Its steps move into this one.

### Contest rules

- The rules are: the named contest is running, and the account has no entry in it.
- They move out of the route to one shared place. The route checks them first, before any file is saved, as today. The module checks them again.
- Both checks answer `409` with today's codes and texts: `CONTEST_NOT_ACTIVE` and `CONTEST_ALREADY_ENTERED`.
- The kind rule (`CONTEST_KIND_REFUSED`) stays in the route. A listing's kind can't change during a save.
- No unique index is added. Existing double entries would make it fail, and the write lock already puts the checks in order.

### Shared content checks

One function checks content and gives either a refusal or the derived fields. Both routes and the Mascot script use it.

- **It takes** the content, the kind, whether the listing is Supporter-only, the request's models, World overview and tags, and whether this is a publish.
- **It checks**, in today's order: size, models, bundled World, linked images on a Supporter-only World, then the Avatar file (default Avatar and license terms).
- **It derives** the tags, models, license terms, app version and format. Tags come from the first of these that has them: the World overview inside the content, the World overview beside the content, the request's own tags.
- An update takes the kind and the Supporter-only state from the stored row, as today. A listing whose end date has passed counts as public, even before the sweep clears its flag.
- An update that sends no content skips the content checks. It still checks the models that it sent, and derives only the tags and models.
- Models are required only on a publish.
- The content is parsed once for the Avatar checks and terms, as today.

The rules for visibility, required dependencies and compatible Worlds are already shared. They stay where they are and still run after the content checks.

The route that marks a listing Supporter-only keeps its own linked-image check. It reads stored content, not a request.

### Callers

**Publish route**

- It keeps the request, permission, contest and required-field checks, in today's order.
- After the module returns, it writes the audit entries in today's order: Supporter-only, pinned, schedule, then Auto-approval. Then it records the publish Signal.
- It then builds today's reply. If that fails, the route logs the error with the listing's ID. It still answers `201`.
- The reduced reply is built from the row that the module returned. It has exactly the ID, kind, name, creation date, update date and review state, under today's field names.
- The client reads the ID, the update date and the review state. Without the review state, it tells the author that a Pending listing is live.
- The same happens when someone deletes the listing before the reply is built.

**Mascot script**

- It keeps its card reading, its account check and its thumbnail cleaning.
- It uses the shared content checks and the module. Its own size check and file cleanup go.
- It writes its two audit entries, Supporter-only and pinned, itself.
- Its error texts and its returned row don't change.

**Update route**

- It uses the shared content checks. Nothing else about it changes.

### Unchanged

- Refusal texts, codes, statuses and the order in which they are checked.
- Reply shapes. A Supporter-only reply still has no content.
- The publish budget and the Review cap.
- Tables and columns.

### Docs

- The internal server docs get a short **Listing publish** section beside the one on Listing edits.

## Testing Decisions

- A good test sends a request, then checks what remains: the answer, the rows, the files on disk, the audit entries and the Signal. It doesn't check how the module does it.
- To change something during a save, a test holds the real content write, makes the change, then lets the write finish.
- To fail a write, a test intercepts the real write, stores some of the bytes, then throws. This works for names made inside the call, and it checks that a partial file goes.
- To fail a cleanup delete, a test takes the file's name from the intercepted write. After the write, it puts a directory in the file's place, then makes a later step fail.
- Two seams, both on the scratch database and scratch storage folders.

**Seam 1: the routes over HTTP**

- A compatible World deleted during the save: `201`, the other links are stored, and the reply shows the stored links.
- A required dependency deleted during the save: the same.
- A link that was missing before the publish: today's `404`, with nothing stored.
- Two entries sent together by one account: one `201`, one `409` `CONTEST_ALREADY_ENTERED`, one row, and no files from the refused one. The test holds both content writes until both requests have reached them.
- A contest that ends during the save: `409` `CONTEST_NOT_ACTIVE`, with nothing stored.
- A step that fails inside the transaction: `500`, no row, no Mark picks, no links, no files, no audit entry and no Signal. One case is public and one is Supporter-only.
- The content can't be written: `500`, no row and no new thumbnail. This is the one file failure tested here, because the bug test must run on main.
- A stored listing whose content can't be read for the reply: `201` with exactly the reduced fields, and one row. One case is live and one is a Pending listing.
- A listing deleted before its reply is built: `201` with the reduced fields. The test holds the content read, deletes the listing, then lets the read continue.
- Content checks: one table of refused inputs, sent to publish and to update. Both give the same status and body. Missing models are the one exception: only a publish refuses them. Existing tests that already cover a row are kept, not copied.
- An update with no content: no content check runs, and the stored license terms, app version and format stay.

**Seam 2: the module**, for the other file failures

- The thumbnail can't be written: no file and no row.
- A cleanup delete fails: the caller still gets the original error, and the log names the listing and the file.

**Bug tests**

- The deleted compatible World, the double entry, the failed content write and the failed reply are written first. Each must fail on main.

**Prior art**: the Listing edit suites, the Supporter publish route suite, the Mascot script suite, the contest entries suite and the Listing removal suite (a directory at the file's name makes a real delete fail). The Supporter and Mascot suites must pass with their expected results unchanged.

## Out of Scope

- Who waits for review, and the Trusted author rule.
- The publish budgets and the Review cap.
- Contest accounts that already have two entries.
- Files that stay after a process crash.
- An author who presses Publish twice outside a contest. Those are two valid requests.
- The update route's own reply. It can also answer `500` after the edit is applied. A retry there makes no second listing.
- The other candidates of the review.

## Further Notes

- An adversarial review and a mediation of this spec ran on 2026-12-21. Their edits are folded in.
- The user approved the scope, the two rules for changes during a save, and the test seams on 2026-12-21.
- A required dependency has no foreign key on purpose. When one is deleted during a save today, the publish stores a link to a missing listing. After this change, the link is left out.
- A dependency that is deleted after the publish still stays named, and Dependency resolution answers `not_found`. This doesn't change.
- An account that is erased during its own publish makes the row fail on its author key. The author gets today's `500`, and now no files stay.
