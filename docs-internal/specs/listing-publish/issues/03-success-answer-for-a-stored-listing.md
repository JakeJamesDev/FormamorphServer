# 03: Success answer for a stored listing

Status: ready-for-agent
Blocked by: 02
Recommended model: Claude Sonnet 5.6 (`claude-sonnet-5-6`)
Reasoning effort: medium
Model rationale: No named risk: one route changes after the commit, the spec names every reply field, and HTTP tests check the whole result.

## What to build

When a listing is stored, the author always gets a success answer. If the full reply can't be built, the route sends the reduced reply. The author then doesn't publish a second copy, and the app still says when a listing waits for review.

See "Publish route" under Callers in the spec.

## Acceptance criteria

- [ ] A stored listing whose content can't be read for the reply answers `201`, and one row exists. One test is a live listing and one is a **Pending listing**.
- [ ] A listing deleted before its reply is built answers `201` with the reduced reply. The test holds the content read, deletes the listing, then lets the read continue.
- [ ] The reduced reply has exactly the ID, kind, name, creation date, update date and review state, under today's field names and in today's reply envelope.
- [ ] The failure is logged with the listing's ID.
- [ ] A reply that can be built doesn't change. A Supporter-only reply still has no content.
- [ ] A failure before the listing is stored still answers with an error.
- [ ] The internal server docs' **Listing publish** section names this rule.
- [ ] The failed-reply tests were seen to fail before the change.
