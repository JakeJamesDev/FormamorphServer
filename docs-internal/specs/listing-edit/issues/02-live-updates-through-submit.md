# 02: Live updates through Submit

Status: ready-for-agent
Blocked by: 01
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: high
Model rationale: High by rule: concurrency and content replacement. Submit must decide hold or apply after staging with no await before the write (R4), and the update route's after-effects read values from before the write.

## What to build

The update route sends its **Listing edit** to the module's Submit. A live edit stages its files in the pending directory and runs the same apply as approval. An author sees the same replies as before. A failed or refused edit now changes nothing and leaves no file (B1, B4), content is replaced in one move (B2), and hold or apply is decided after staging from a fresh read (B5).

See "The module's interface", "The one apply", rulings R2 and R4, and "What stays where" in the spec.

## Acceptance criteria

- [ ] Submit takes the listing, the editor and one Listing edit, and returns Applied with the new row, Held with the pending payload, or Empty.
- [ ] Submit stages its files first. It then reads the listing row again and decides hold or apply, and runs the merge or the apply, with no await in between. The Supporter-only flag, the content target and the replaced thumbnail come from that read.
- [ ] The hold rule lives in the module. The module has a Holds entry point, and the Review cap gate uses it before the body parse. Who is held does not change.
- [ ] The pending payload helper lives in the module.
- [ ] A Held Submit deletes the held files that its merge replaced.
- [ ] A live edit never writes to the listing's Pending update. A test through HTTP sends a staff edit with content and mark picks to a listing with a waiting update: the edit applies, and the author's Pending update, held files and held picks are unchanged.
- [ ] A refused image or content past the size cap answers with today's status, changes no row, and leaves no file in the pending, thumbnail or content directories.
- [ ] A module-level test blocks the content move with a directory at the live content name, after the thumbnail moved. The rows, the live thumbnail and the old thumbnail are unchanged, and no staged file stays.
- [ ] The update route keeps its request checks and its four after-effects, in today's order, after any outcome, Empty included. A test through HTTP pins that an empty update by the author of a rejected listing still resubmits it.
- [ ] A parity table through HTTP sends the same edit twice, once where it applies at once and once where it is held and then approved. It covers fields, a thumbnail, content with mark picks, visibility, and a mixed edit. It compares the row, Revision, Stand-in flag, mark picks, visibility and files, and excludes the update date and file names.
- [ ] The Revision rises when the edit carries any field, a thumbnail or content, and also when a sent value equals the stored one. The parity table has a thumbnail-only row and a same-value row.
- [ ] The two thumbnail tests from 1083ece pass unchanged.
- [ ] No other existing test file changes. A test that needs an edit to pass is reported to the spec session as a finding, and work stops until it is answered.
- [ ] A mutation check is recorded for each of the four shared rules: Stand-in flag, Revision raise, mark picks with content, and no raise for visibility.
- [ ] Internal docs that describe the update flow match B1, B2, B4 and B5.
- [ ] The full suite time is reported before and after.
