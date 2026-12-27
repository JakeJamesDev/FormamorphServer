# 01: Drop the linked-image rule

Status: ready-for-agent
Blocked by: None (can start immediately)
Recommended model: Claude Sonnet 5.6 (`claude-sonnet-5-6`)
Reasoning effort: medium
Model rationale: Default rule: it removes a settled check and its tests, and has no named risk. The spec leaves no judgment open.

## What to build

A Supporter-only World may link images and sounds. An admin can publish one, an author can update one, and staff can turn Supporter-only on for one. The refusal and its code go away completely. No warning replaces them.

See "Linked images" and "Testing Decisions" in the spec. The rest of the staff route stays as it is; ticket 02 changes it.

## Acceptance criteria

- [ ] A publish of a Supporter-only World with a linked image in its content answers `201`. So does one with a linked sound in its Media List.
- [ ] An update that adds a linked image to a Supporter-only World answers `200`, and the stored content holds the link.
- [ ] The staff route turns Supporter-only on for a World with a linked image in its live content. It does the same for one with a linked image in a waiting Pending update.
- [ ] A mod can approve that Pending update after the flag is on. The content lands in the private area with its link.
- [ ] A linked cover is passed over, and the next embedded image that can be marked carries the account's mark. The linked address reaches the Supporter unchanged.
- [ ] No code, test or error code of the old check is left. The shared content checks no longer take the Supporter-only state.
- [ ] The staff route reads no content file before it turns the flag on.
- [ ] All other content refusals keep their text, status and order, on publish and on update.
- [ ] The tests that expected the refusal now expect the accepting cases above. All other Supporter suites pass with their expected results unchanged.
- [ ] A search of the internal server docs finds no text that still describes the check, except the deploy history.
