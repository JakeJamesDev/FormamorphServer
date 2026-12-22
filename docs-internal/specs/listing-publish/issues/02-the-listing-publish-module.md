# 02: The Listing publish module

Status: ready-for-agent
Blocked by: 01
Recommended model: Claude Opus 5.6 (`claude-opus-5-6`)
Reasoning effort: high
Model rationale: Named risk, concurrency: publishes overlap each other, removals and contest ends, and a wrong order stores half a listing, a second contest entry or a public copy of private content.

## What to build

The **Listing publish** module, with the publish route and the Mascot script on it. A new listing is stored complete, or nothing of it stays. A linked listing that is deleted during the save is left out. The contest rules are checked again when the listing is stored.

See "The module", "Contest rules", "Callers" and "Docs" in the spec. The reduced reply is ticket 03: here, the route builds today's reply, and a failure in it still answers as today.

## Acceptance criteria

- [ ] One transaction holds the row, the Supporter-only flag, schedule and pin, the Mark picks, the required dependencies, the compatible Worlds and the contest entry. No `await` is inside it.
- [ ] A step that fails inside the transaction leaves no row, Mark picks, links, files, audit entry or Signal, and answers `500`. One test is public and one is Supporter-only.
- [ ] A compatible World or a required dependency deleted during the save is left out. The publish answers `201`, the other links are stored, and the reply shows the stored links. A Listing edit uses the same code for this rule.
- [ ] A link that was missing before the publish still answers `404` and stores nothing.
- [ ] The contest rules live in one shared place. The route checks them before any file is saved, and the module checks them again before its first write.
- [ ] Two entries sent together by one account give one `201` and one `409` `CONTEST_ALREADY_ENTERED`, one row, and no files from the refused one. The test holds both content writes until both requests have reached them.
- [ ] A contest that ends during the save answers `409` `CONTEST_NOT_ACTIVE` and stores nothing.
- [ ] A content file that can't be written leaves no row, no thumbnail and no partial content file. The test runs through the route.
- [ ] A thumbnail that can't be written leaves no row and no partial file. The shared image save does this cleanup, so avatars, event posters and pending thumbnails get it too.
- [ ] A cleanup delete that fails doesn't replace the original error. The module's log names the listing's ID and the file. The shared image save's log names the file.
- [ ] The module applies the stand-in thumbnail and sets the placeholder flag, as the spec describes.
- [ ] The row that the module returns shows the Supporter-only flag, the end date and the pin.
- [ ] Supporter-only content is only ever in the private area.
- [ ] The route and the Mascot script write their own audit entries, after the commit and in today's order. An Auto-approval is logged only for a stored listing.
- [ ] The module that creates a Supporter-only listing today is deleted, with no reference left. The Supporter publish and Mascot script suites pass with their expected results unchanged.
- [ ] The transaction takes the write lock at the start. The in-memory test database can't show this: check it with two connections to one scratch file, and record the result under "Landed".
- [ ] The internal server docs have a short **Listing publish** section beside the one on Listing edits.
- [ ] The tests for the deleted compatible World, the double entry and the failed content write were seen to fail before the change.
