# 01: Drop the linked-image rule

Status: ready-for-human
Blocked by: None (can start immediately)
Recommended model: Claude Sonnet 5.6 (`claude-sonnet-5-6`)
Reasoning effort: medium
Model rationale: Default rule: it removes a settled check and its tests, and has no named risk. The spec leaves no judgment open.

## What to build

A Supporter-only World may link images and sounds. An admin can publish one, an author can update one, and staff can turn Supporter-only on for one. The refusal and its code go away completely. No warning replaces them.

See "Linked images" and "Testing Decisions" in the spec. The rest of the staff route stays as it is; ticket 02 changes it.

## Acceptance criteria

- [x] A publish of a Supporter-only World with a linked image in its content answers `201`. So does one with a linked sound in its Media List. (the two "publishes one" tests in `supporterWorld.test.js`)
- [x] An update that adds a linked image to a Supporter-only World answers `200`, and the stored content holds the link. ("takes an update that adds a link, and stores it")
- [x] The staff route turns Supporter-only on for a World with a linked image in its live content. It does the same for one with a linked image in a waiting Pending update. ("turns the flag on for a world that links images"; the Pending update test in `supporterEndDate.test.js`)
- [x] A mod can approve that Pending update after the flag is on. The content lands in the private area with its link. ("flags the listing, and a mod can then approve the update into the private area")
- [x] A linked cover is passed over, and the next embedded image that can be marked carries the account's mark. The linked address reaches the Supporter unchanged. ("gives the free mark to a 5th character with a linked cover")
- [x] No code, test or error code of the old check is left. The shared content checks no longer take the Supporter-only state. (searched `src` and `tests`; `linkedImages.js` is deleted)
- [x] The staff route reads no content file before it turns the flag on. (read in the diff: the pre-check is gone)
- [x] All other content refusals keep their text, status and order, on publish and on update. (that code is unchanged in the diff; `npm test` passes)
- [x] The tests that expected the refusal now expect the accepting cases above. All other Supporter suites pass with their expected results unchanged. (`npm test` passes; both reviews read the removed cases)
- [x] A search of the internal server docs finds no text that still describes the check, except the deploy history. (searched `docs-internal/server.md`; the one hit is deploy history)

## Landed

Review: both agents ran. Standards found one dead import, now removed. Spec found nothing to change.

**Not verified**

- Nothing. Every criterion is ticked.

**For you**

- Nothing.
