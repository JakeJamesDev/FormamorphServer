# 03: Success answer for a stored listing

Status: ready-for-human
Blocked by: 02
Recommended model: Claude Sonnet 5.6 (`claude-sonnet-5-6`)
Reasoning effort: medium
Model rationale: No named risk: one route changes after the commit, the spec names every reply field, and HTTP tests check the whole result.

## What to build

When a listing is stored, the author always gets a success answer. If the full reply can't be built, the route sends the reduced reply. The author then doesn't publish a second copy, and the app still says when a listing waits for review.

See "Publish route" under Callers in the spec.

## Acceptance criteria

- [x] A stored listing whose content can't be read for the reply answers `201`, and one row exists. One test is a live listing and one is a **Pending listing**. (listingPublish: the live and pending cases)
- [x] A listing deleted before its reply is built answers `201` with the reduced reply. The test holds the content read, deletes the listing, then lets the read continue. (listingPublish: "when the listing is deleted first")
- [x] The reduced reply has exactly the ID, kind, name, creation date, update date and review state, under today's field names and in today's reply envelope. (toEqual on the whole reply body)
- [x] The failure is logged with the listing's ID. (logLine assertion on the listing ID)
- [x] A reply that can be built doesn't change. A Supporter-only reply still has no content. (full suite passes; supporterPublishRoute: no contentData)
- [x] A failure before the listing is stored still answers with an error. (listingPublish: a file that cannot be written, a step that fails inside the transaction)
- [x] The internal server docs' **Listing publish** section names this rule. (docs-internal/server.md, step 5)
- [x] The failed-reply tests were seen to fail before the change. (all three answered 500 before the change)

## Landed

Review: own read in place of the two agents (83 changed lines, medium effort).

**Not verified**

- Nothing.

**For you**

- Nothing.
