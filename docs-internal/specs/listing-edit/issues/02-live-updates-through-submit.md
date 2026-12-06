# 02: Live updates through Submit

Status: ready-for-human
Blocked by: 01
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: high
Model rationale: High by rule: concurrency and content replacement. Submit must decide hold or apply after staging with no await before the write (R4), and the update route's after-effects read values from before the write.

## What to build

The update route sends its **Listing edit** to the module's Submit. A live edit stages its files in the pending directory and runs the same apply as approval. An author sees the same replies as before. A failed or refused edit now changes nothing and leaves no file (B1, B4), content is replaced in one move (B2), and hold or apply is decided after staging from a fresh read (B5).

See "The module's interface", "The one apply", rulings R2 and R4, and "What stays where" in the spec.

## Acceptance criteria

- [x] Submit takes the listing, the editor and one Listing edit, and returns Applied with the new row, Held with the pending payload, or Empty. (`ListingEdit.submit`; outcomes `applied`, `held`, `empty`. It takes the listing id, because it reads the row again.)
- [x] Submit stages its files first. It then reads the listing row again and decides hold or apply, and runs the merge or the apply, with no await in between. The Supporter-only flag, the content target and the replaced thumbnail come from that read. (`settle` in `src/models/ListingEdit.js`: one synchronous transaction after staging; the apply reads the row from it.)
- [x] The hold rule lives in the module. The module has a Holds entry point, and the Review cap gate uses it before the body parse. Who is held does not change. (`ListingEdit.holds`; `reviewCap.js` calls it; the side routes import it. Existing review cap tests pass.)
- [x] The pending payload helper lives in the module. (`ListingEdit.pendingFields`; removed from `utils/listingReview.js`.)
- [x] A Held Submit deletes the held files that its merge replaced. (`submit` deletes `replacedFiles`; existing pending update tests pass.)
- [x] A live edit never writes to the listing's Pending update. A test through HTTP sends a staff edit with content and mark picks to a listing with a waiting update: the edit applies, and the author's Pending update, held files and held picks are unchanged. (`a staff edit beside a waiting Pending update` in `tests/listingEditSubmit.test.js`.)
- [x] A refused image or content past the size cap answers with today's status, changes no row, and leaves no file in the pending, thumbnail or content directories. (`a refused live edit` (two cases), and `through the update route answers 500` for a failure after staging.)
- [x] A module-level test blocks the content move with a directory at the live content name, after the thumbnail moved. The rows, the live thumbnail and the old thumbnail are unchanged, and no staged file stays. (`a live edit whose content cannot move > changes nothing and leaves no staged file`.)
- [x] The update route keeps its request checks and its four after-effects, in today's order, after any outcome, Empty included. A test through HTTP pins that an empty update by the author of a rejected listing still resubmits it. (`an empty update > by the author of a rejected listing still sends it back to the queue`; existing quarantine and audit tests pass.)
- [x] A parity table through HTTP sends the same edit twice, once where it applies at once and once where it is held and then approved. It covers fields, a thumbnail, content with mark picks, visibility, and a mixed edit. It compares the row, Revision, Stand-in flag, mark picks, visibility and files, and excludes the update date and file names. (`the same edit, live and through approval`: 10 rows, with dependency and compatibility rows added.)
- [x] The Revision rises when the edit carries any field, a thumbnail or content, and also when a sent value equals the stored one. The parity table has a thumbnail-only row and a same-value row. (parity rows `a thumbnail only` and `a value equal to the stored one`.)
- [x] The two thumbnail tests from 1083ece pass unchanged. (`PUT /api/worlds/:id thumbnail` in `tests/worlds.test.js`, file untouched.)
- [x] No other existing test file changes. A test that needs an edit to pass is reported to the spec session as a finding, and work stops until it is answered. (the diff against Base adds one test file and changes none.)
- [x] A mutation check is recorded for each of the four shared rules: Stand-in flag, Revision raise, mark picks with content, and no raise for visibility. (see Mutation checks below.)
- [x] Internal docs that describe the update flow match B1, B2, B4 and B5. (new "Listing edits" section in `docs-internal/server.md`; one line in the listing-review spec.)
- [x] The full suite time is reported before and after. (104.4 s before, 64.6 s after; see Timing below.)

## Landed

**Mutation checks.** Each broke `src/models/ListingEdit.js` once, ran six related test files, then restored and grep-verified the source.

| Rule broken | Red tests |
|---|---|
| Stand-in flag (`placeholder = 0` removed) | parity `a thumbnail over a stand-in` |
| Revision raise (a thumbnail no longer counts) | parity `a thumbnail only`; worlds `removes the old thumbnail once the new one is stored` |
| Mark picks with content (`MarkPicks.set` removed) | 6, the staff-edit test and 4 in `supporterMarkPicks.test.js` among them |
| No raise for visibility (visibility raises) | parity `visibility`; linkedContent `can be made public and unlisted again` |
| Old thumbnail delete (removed) | worlds `removes the old thumbnail once the new one is stored` |

**Timing.** Full suite 104.4 s before, with 3 timeouts under machine load and my edits landing mid-run. 64.6 s after, in the gate run: 174 files, 4665 tests, all green.

**Coverage.** `ListingEdit.js` 89% statements, 85% branches from the module and route test files. Uncovered: the changelog replay and `pendingFields` (the side-route tests cover them), and the log line when a thumbnail cannot move back.

**Not verified**

- B5 has no test, as the spec says: its window needs the setting or the listing's state to change within one request.

**For you**

- Nothing a player can judge: replies and statuses do not change.
