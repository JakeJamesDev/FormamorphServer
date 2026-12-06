# 01: Approval through the Listing edit module

Status: ready-for-agent
Blocked by: None (can start immediately)
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: high
Model rationale: High by rule: it changes how a listing's content and thumbnail are replaced. File moves run inside the transaction (R1), and a wrong order or a missed move-back loses a file in a way the existing tests do not show.

## What to build

A new **Listing edit module** holds the one apply, and approval of a **Pending update** runs through it. A mod's approval writes the same rows and files as today. The one visible change is B3: an approval whose files cannot move now fails whole, and the Pending update stays so the mod can try again.

See "The one apply", ruling R1 and "Behavior changes" in the spec. Those sections are the contract. Submit, Holds and Changelog entry ids are not part of this ticket.

## Acceptance criteria

- [ ] The module has an Approve entry point that takes a listing id and returns the new row, or nothing when no Pending update waits. The review routes call it, and the Pending update model no longer applies an update itself.
- [ ] The apply is one function that takes an edit as a value, with its files already staged. Approve builds that value from the held row. Nothing in the apply reads the Pending update.
- [ ] The apply runs the spec's seven steps in one transaction, in the spec's order. Steps 1 and 3 are one write through the existing row writers.
- [ ] The apply takes mark picks as a value. Only Approve reads and discards the held picks.
- [ ] The staged thumbnail moves first and the staged content last, both inside the transaction. The replaced thumbnail is deleted after the commit.
- [ ] When the content move fails, the thumbnail moves back to its staged name, the rows roll back, and the request fails.
- [ ] After a failed approval the Pending update still waits with both held files in the pending directory. A second approval succeeds once the cause is gone.
- [ ] A module-level test proves the two lines above with real scratch directories and no mock file store: a directory at the live content name blocks the move. It asserts the rows, the live thumbnail and the old thumbnail are unchanged.
- [ ] The existing test for a held file gone before approval passes unchanged.
- [ ] Two approvals of one listing at the same time still apply once.
- [ ] No existing test file changes, apart from a test that pins B3's old answer. A test that needs any other edit to pass is reported to the spec session as a finding, and work stops until it is answered.
- [ ] A mutation check is recorded for the old-thumbnail delete and for the thumbnail move-back: each is broken once, a test goes red, and the source is restored.
- [ ] Internal docs that describe approval match B3.
- [ ] The full suite time is reported before and after.
