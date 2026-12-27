# Spec: Supporter-only Window

Status: done
Status note: Closed 2026-12-27. Tickets 01–02, last landing 4127ada. Review: spec text corrected; two descriptions and an unused field fixed in 201e047. Gates green on 2026-12-27: 6,243 tests in 62.5 s, before that fix; its 453 affected tests pass after it. Not deployed.
Spec session: supporter-window — spec

Uses the GLOSSARY.md words **Supporter-only window**, **Listing**, **Entry**, **Contest**, **Decided**, **Listing publish**, **Listing edit**, **Pending update** and **Tier**. Comes from the 2026-12-27 architecture review, candidate 1. All of the work is on the server. The Formamorph client does not change.

## Problem Statement

Four places open, change or end a Supporter-only window: the publish route, the staff route, the Mascot script and the hourly sweep. Each holds its own part of the rules, so they disagree.

| What happens | What staff or readers get |
|---|---|
| Staff turn Supporter-only on for a contest Entry | It works. Publish refuses the same thing, and the server docs say it can't happen. |
| An admin publishes with a plain end date | The Audit log never shows the date. The staff route logs it. |
| A window ends | The listing stays pinned at the top until staff notice. |
| A window ends, but its cached copies can't be listed | Its Audit log entry is lost for good. Staff who ended it also get a `500`. |
| Staff open a new window while the sweep runs | The sweep can end the new window and make the content public. |

Scratch tests on 2026-12-27 showed all five.

The rule against linked images also costs more than it gives. It needs file reads before the switch, for the live content and a Pending update. It needs a second check on Listing edits. A change that arrives during a check can still pass it.

The end-date rule ("has this window ended?") is written four times: once in code and three times in database queries.

## Solution

One **Supporter-only window** module opens, changes and ends every window. All four callers use it.

- A contest Entry can never have a window, on any route.
- Every new window logs its end date when it has one.
- Ending a window also unpins the listing.
- A failed cleanup no longer loses the log entry.
- The sweep never ends a window that is still running.
- Supporter-only Worlds may link images and sounds. The old rule goes away.

## User Stories

1. As a contest entrant, I want my Entry to stay open to everyone, so that every player can see and judge it.
2. As a player, I want a past Entry to stay open after the Contest is Decided, so that I can still download a winner.
3. As an admin, I want a clear refusal when I turn Supporter-only on for an Entry, so that I know why it did not work.
4. As an admin, I want to turn it on for a listing that was withdrawn from a contest, so that the refusal covers real Entries only.
5. As an admin, I want to change or end the window of an Entry that already has one, so that I am not stuck with it.
6. As an admin, I want to publish a Supporter-only World with linked images, so that I don't have to embed each one.
7. As an admin, I want to turn Supporter-only on for a World with linked images, so that both ways follow one rule.
8. As an author, I want to update a Supporter-only World with linked images, so that my edits follow the same rule as a public World.
9. As a mod, I want to approve a Pending update with linked images on a Supporter-only World, so that review has no special case.
10. As an admin, I want the end date of a new listing in the Audit log, so that I can see when it was meant to open.
11. As an admin, I want a publish and the staff switch to write the same entries for the same window, so that the log reads the same.
12. As an admin, I want each change of the end date or schedule logged once, and nothing logged when nothing changed, as today.
13. As a player, I want the top of a list to hold only what staff pinned on purpose, so that old exclusives don't stay first.
14. As an admin, I want a listing unpinned when I open it to everyone, so that I don't have to do it as a second step.
15. As an admin, I want the same when the end date passes, so that it works while I am away.
16. As an admin, I want the unpin in the Audit log, so that I know why a listing moved.
17. As an admin, I want no unpin entry for a listing that was not pinned, so that the log holds only real changes.
18. As an admin, I want to pin a listing again after its window ends, so that the pin stays my choice.
19. As a player, I want a listing open to everyone exactly at its end date, as today, so that I don't wait for the sweep.
20. As a Supporter, I want each Tier to open on its own date, as today, so that my benefit doesn't change.
21. As a Supporter, I want my installed copies kept and updated as today, so that the server change doesn't affect them.
22. As an admin, I want a new window on a listing whose old one has passed to give one result, whether or not the sweep has run.
23. As an admin, I want a failed switch to change nothing, so that the content is never public by mistake.
24. As an admin, I want a success answer when the window ended but a cached copy could not be deleted, so that the answer matches the listing.
25. As the owner, I want that failure in the server log with the listing's ID, so that I can clean up.
26. As an admin, I want the Mascot script to give the same result as today, so that my steps don't change.
27. As a player with a released client, I want the same reply shapes, so that the app works without an update.
28. As a maintainer, I want one place for the end-date rule, so that a route and a query can't disagree.
29. As a maintainer, I want one place that ends a window, so that a new step reaches both the staff route and the sweep.
30. As a test author, I want tests to enter through the routes and the sweep, so that they check what people get.

## Implementation Decisions

### The module

A new **Supporter-only window** module owns every write to the flag, the end date, the expiry date and the schedule rows. It has three actions.

| Action | It takes | It gives |
|---|---|---|
| **Open** | The listing, an end date or none, schedule rows or none | The new row and the log entries, or a refusal |
| **Change** | The listing, and the parts of the window that the request named | The same. No entries when nothing changed. |
| **End** | The listing, the time, and whether staff or the date ended it | The new row and the log entries |

- The staff route sends one "on" request. The module decides between Open and Change, because only it knows whether a window is running.
- The caller writes the log entries in the order that the module gives. It uses its own actor, except for a window that its date ended. The module writes none. This keeps the ruling of the Listing publish spec. Every entry carries the listing's ID.
- The module reads the listing and changes its rows in one transaction. The transaction takes the write lock at the start. Inside a Listing publish, it is part of that transaction. The content file moves last, inside it. A failed move rolls back the rows, and the file stays where it was.
- Nothing in that transaction waits, so no other request can come between its read and its write.
- Open can also run inside the Listing publish transaction. The content is already private there, so nothing moves.
- The World model loses its own functions for these writes. Its reads of the schedule rows stay.

### Open

- It refuses a listing that is an Entry in any contest, whatever the contest's state. A withdrawn listing, or one that a canceled contest released, is not an Entry. The refusal comes before any change, also when an old window has passed.
- The staff route answers `400` with the text "A contest entry cannot be Supporter-only". It comes after today's date and schedule refusals, in the place of the linked-image check.
- Publish keeps its own refusal and text. It answers before any file is saved.
- The entries come in this order: Supporter-only on, end date, schedule. The end-date entry is written whenever the new window has an end date, also when it comes from the schedule. The staff route does this today.
- Publish writes: Supporter-only on, pinned, end date, schedule, then Auto-approval. Listing publish puts its own pin entry second and returns the list. The publish route and the Mascot script write that list. The route adds the Auto-approval.
- An old window can have passed while the sweep has not run. Open then ends it and starts the new one in one transaction. The content is already private, so no file moves. The cached copies stay valid, so no cleanup runs. The entries of both come back in order. Those for the old window have no actor, because its date ended it.

### Change

- Today's rules stay: which part wins when both are possible, the order of the Tiers, a stage that a new public date would strand, and what `null` clears.
- An Entry that already has a window can still change it.

### End

- It clears the flag and the end date, sets the expiry date, moves the content to the public area, and unpins the listing. A pin that staff added by hand goes too. When the date ended the window, a pin set after that date stays.
- It leaves the old schedule rows, as today. Payloads hide them, and the next window replaces them.
- The sweep passes a listing that it read earlier. The module ends the window only if its end date has still passed. If not, or if the listing is gone, it changes nothing and gives no entries.
- Staff can turn Supporter-only off after the date has passed but before the sweep. The date then ended the window, so the entries are the sweep's, with no actor.
- The entry is `listing_supporter_only_cleared` when staff end it, and `listing_supporter_expired` when the date does. When the listing was pinned, `listing_unpinned` follows, with the same actor. The sweep has no actor.
- After the commit, the caller writes the entries. It then runs the module's cleanup of the per-account cached copies.
- The cleanup never throws. It uses the deletes that report a failure, as Listing removal does. When it can't list the copies or delete one, it logs the listing's ID. The window stays ended, and the staff route answers `200`.
- Turning Supporter-only off on a listing that has none changes nothing and logs nothing, as today.

### The end-date rule

- The rule for one row and the same rule as a query condition sit side by side in the existing end-date helper. The helper loads no model, so the World model and the new module can both use it.
- The three queries use that condition: windows that are due, current Supporter-only listings, and expired ones.
- Reads stay exact at the end date. Only the stored flag, the file's place and the pin wait for the sweep, for up to an hour. Hidden Gems reads the stored flag and the pin, so it waits too. After the unpin, a World can become a Hidden Gem.

### Linked images

- The check goes away on publish, on Listing edits and on the staff route. The code `SUPPORTER_LINKED_IMAGES` goes with it. The client never reads it.
- The shared content checks no longer need to know whether the listing is Supporter-only.
- There is no warning in its place. The user chose this knowing the effects: a linked image is public at its own address, it carries no watermark, and a World that links every image can't be traced.
- Watermarks work as today. A linked cover is passed over, and the next embedded image takes its mark.
- This replaces rulings R11 and R33 of the Supporter Worlds spec. It also replaces these parts of the Listing publish spec: the linked-image step of the content checks and their Supporter-only input, the staff route's own check, the log order of a Supporter-only publish, and the Mascot script's own two entries.

### Unchanged

- Who may use each route, reply shapes, and all other refusals with their order.
- Which Tier may download, and when.
- Tables and columns.

### Docs

- The internal server docs: the Supporter-only section names the Entry rule for both routes, the unpin and the module. No section there describes the linked-image check, except the deploy history, which stays.

## Testing Decisions

- A good test sends a request or runs the sweep, then checks the answer, the rows, the place of the file, the pin and the Audit log. It never checks how the module works.
- **One seam:** the HTTP routes, on the scratch database and scratch storage. The sweep has no route, so a test calls it directly, as today. The Mascot script's suite stays as it is. No test calls the new module.

**Bug tests.** These are written first, and each must fail on main:

- Turning it on for an Entry: `400`, and the row, the file and the log don't change. One case while the contest runs, one after it is Decided.
- A publish with a plain end date: the log holds it, in the order above.
- Ending by staff and ending by the sweep: both unpin, and both log it.
- Cached copies that can't be listed, for the sweep and for a staff end: the window ends and its entry is written. Staff get `200`. A test makes one read of the folder fail.
- Two windows are due, and staff open a new one on the second during the first one's cleanup. The new window stays, and its content stays private.
- Linked images: accepted on publish, on an update and on the staff route.

**More cases**

- An Entry that already has a window: its end date can change, and staff can end it. The test sets the flag in the database, because no route can make this state.
- A withdrawn Entry can get a window.
- Ending a listing that was not pinned writes no unpin entry.
- A pin set after the end date stays when the sweep runs. A pin set before it goes.
- A new window after a passed one: the same rows, pin and log entries with and without a sweep in between.
- A content file that can't move when a window opens: `500`, no flag, no schedule rows, no log entry, and the content still public. The same for ending, with the content still private.
- A cached copy that can't be deleted, for the sweep and for a staff end: the entry is written, and the server log names the listing's ID. Staff get `200`. A test puts a directory at the copy's name.
- An Entry whose window has passed: a new window is refused, and nothing changes.
- Supporter-only turned off after the date passed, before the sweep: the sweep's entries, with no actor.
- A World with a linked cover: the next embedded image carries the mark.

**Tests that change**

- The linked-image refusals in the Supporter World, end date and content check suites are replaced by the accepting cases. The user's ruling changes this behavior; no test is weakened to pass.
- The Listing publish test that lists exact log entries gains the end date.
- Two end date tests publish with a duration, so their logs now start with that date. One lists the exact dates and gains it first. The other expects no entry; it now checks that the refused calls add none.
- All other Supporter suites pass with their expected results unchanged.

**Prior art:** the Supporter-only, end date, Tier schedule, Supporter publish route and Pin suites. The Listing removal suite shows how to make a real delete and a folder read fail.

## Out of Scope

- The routes that deliver content, and which Tier may download. That is candidate 2 of the review.
- The pins of listings that opened before this change. Staff unpin them by hand.
- Cached copies that a failed cleanup leaves on disk. A later Listing removal does not delete them.
- The other candidates and small defects of the review.

## Further Notes

- The user settled the rulings in a grill on 2026-12-27, and the test seam on the same day.
- An adversarial review and a mediation of this spec ran on 2026-12-27. Their edits are folded in. The user then confirmed that the linked-image rule goes, and ruled that a pin set after the end date stays.
- Not checked: whether the live server has an Entry with a window. The rule works either way.
- The client keeps showing the pin on a card after staff open the listing, until its next catalog read. The Audit log screen has no labels of its own for the end-date, schedule and expiry entries. It shows the sweep's unpin as done by "Someone". All are small client fixes, not part of this work.
- Linked images on Supporter-only Worlds are already normal World content for the client. No client check was found that refuses them.
