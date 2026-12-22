# 02: The Listing publish module

Status: ready-for-human
Blocked by: 01
Recommended model: Claude Opus 5.6 (`claude-opus-5-6`)
Reasoning effort: high
Model rationale: Named risk, concurrency: publishes overlap each other, removals and contest ends, and a wrong order stores half a listing, a second contest entry or a public copy of private content.

## What to build

The **Listing publish** module, with the publish route and the Mascot script on it. A new listing is stored complete, or nothing of it stays. A linked listing that is deleted during the save is left out. The contest rules are checked again when the listing is stored.

See "The module", "Contest rules", "Callers" and "Docs" in the spec. The reduced reply is ticket 03: here, the route builds today's reply, and a failure in it still answers as today.

## Acceptance criteria

- [x] One transaction holds the row, the Supporter-only flag, schedule and pin, the Mark picks, the required dependencies, the compatible Worlds and the contest entry. No `await` is inside it. (`store` in src/models/ListingPublish.js; spec review; without the transaction, 4 tests fail)
- [x] A step that fails inside the transaction leaves no row, Mark picks, links, files, audit entry or Signal, and answers `500`. One test is public and one is Supporter-only. (`leaves nothing of a public World` and `leaves nothing of a Supporter-only World`)
- [x] A compatible World or a required dependency deleted during the save is left out. The publish answers `201`, the other links are stored, and the reply shows the stored links. A Listing edit uses the same code for this rule. (`a linked listing deleted during the save`, 2 tests; both modules use `World.existingIds`)
- [x] A link that was missing before the publish still answers `404` and stores nothing. (`a link that was missing before the publish`, 2 tests)
- [x] The contest rules live in one shared place. The route checks them before any file is saved, and the module checks them again before its first write. (src/utils/contestEntry.js; read in the diff)
- [x] Two entries sent together by one account give one `201` and one `409` `CONTEST_ALREADY_ENTERED`, one row, and no files from the refused one. The test holds both content writes until both requests have reached them. (`takes one of two entries sent together by one account`)
- [x] A contest that ends during the save answers `409` `CONTEST_NOT_ACTIVE` and stores nothing. (`refuses the entry when the contest ends, and stores nothing`)
- [x] A content file that can't be written leaves no row, no thumbnail and no partial content file. The test runs through the route. (`leaves no row, no thumbnail and no partial content`, over HTTP)
- [x] A thumbnail that can't be written leaves no row and no partial file. The shared image save does this cleanup, so avatars, event posters and pending thumbnails get it too. (`stores nothing when the thumbnail cannot be written`; `the shared image save`, one test for each other image)
- [x] A cleanup delete that fails doesn't replace the original error. The module's log names the listing's ID and the file. The shared image save's log names the file. (`keeps the original error when …`, 3 tests)
- [x] The module applies the stand-in thumbnail and sets the placeholder flag, as the spec describes. (`placeholderFlag.test.js`)
- [x] The row that the module returns shows the Supporter-only flag, the end date and the pin. (`returns the row as it is after the last write`)
- [x] Supporter-only content is only ever in the private area. (`writes the content to the private area before the row exists` in `supporterPublishRoute.test.js`)
- [x] The route and the Mascot script write their own audit entries, after the commit and in today's order. An Auto-approval is logged only for a stored listing. (`come in order, with the Auto-approval last`; the Mascot script by reading)
- [x] The module that creates a Supporter-only listing today is deleted, with no reference left. The Supporter publish and Mascot script suites pass with their expected results unchanged. (searched src, tests and docs-internal; both suites pass unchanged)
- [x] The transaction takes the write lock at the start. The in-memory test database can't show this: check it with two connections to one scratch file, and record the result under "Landed". (two connections, result below)
- [x] The internal server docs have a short **Listing publish** section beside the one on Listing edits. (docs-internal/server.md)
- [x] The tests for the deleted compatible World, the double entry and the failed content write were seen to fail before the change. (all three failed on 2ba9889: `500`, two `201`, and two files left)

## Landed

**Write lock check** (one scratch file; a second process held the write lock for 1.5 s and wrote a row)

- With the lock at the start: the publish waited 1551 ms, then stored the listing.
- Control, with the lock taken at the first write: the publish failed after 6 ms with `SQLITE_BUSY`, and left no row or file.

**Tests**: 16 bugs were put back one at a time. 15 failed a test at once. The other one, Mark picks
stored for every kind, got a new test that fails with it.

**Not verified**

- None.

**For you**

- None. Only the failure cases change.
