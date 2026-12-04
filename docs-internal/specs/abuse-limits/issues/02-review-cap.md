# 02: Review cap

Status: ready-for-human
Blocked by: 01
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: medium
Model rationale: Medium by default: the rules are settled in the spec and each has an HTTP test. No in-repo example covers a size check before the parse, so Opus.

## What to build

One account can hold at most 500 MB in review. A publish or an update that would pass that total is refused with a reason the app can show, and nothing is written to disk.

See "Review cap" and "Order of checks" in the spec. The check sits after the ownership check that ticket 01 adds.

## Acceptance criteria

- [x] Held bytes are the sizes on disk of the content file and the thumbnail file of each of the account's **Pending listings** and **Pending updates**. Tests "counts a Pending listing's thumbnail file", "counts a Pending update's files", "counts only the account's own work", "counts a missing held file as nothing".
- [x] The check adds the request's declared length to the held bytes. Over 500 MB, the server answers `429` with `code: "REVIEW_FULL"`. Test "passes a publish that brings the total to the cap exactly, and refuses one byte more".
- [x] The check runs before the body parse: a refused request with a body that is not JSON gets `REVIEW_FULL`, not the parser's `400`. Test "refuses before the parse, and writes nothing".
- [x] A refused publish leaves no new file in storage. Same test: the worlds, thumbnails and pending folders are unchanged.
- [x] A request with no declared length counts as the parser's limit of 120 MB. Test "counts a request with no declared length…", with a chunked body.
- [x] A request that replaces held files subtracts what its target holds: an edit to a Pending listing, and an edit that joins a Pending update. Tests "subtracts what a Pending listing holds…", "subtracts what a Pending update holds…"; ruling: counted with the setting off, test "counts an edit to a Pending listing with the review setting off".
- [x] A submission that is approved at once is never counted or refused. A staff account is never refused. Tests "never counts a Trusted author's publish…", "never counts a publish, or an edit to an approved listing, with the review setting off", "never refuses staff".
- [x] A **Trusted author**'s **Resubmission** is counted, and so is a Trusted author's edit that joins a waiting update. Tests "counts a Trusted author's Resubmission", "counts a Trusted author's edit that joins a waiting update".
- [x] A rejected listing does not count until a Resubmission. Test "does not count a rejected listing"; ruling tests "passes a Resubmission of a large rejected listing…" and "refuses a Resubmission whose declared length passes the room left".
- [x] A world with six required dictionaries, each a Pending listing, passes under the cap. Test "passes a world whose six required dictionaries each wait in review": six 5 MB dictionaries, the world counted at 120 MB.
- [x] The tests put held files of real size on disk for seeded pending rows. They do not upload 500 MB. `pendingListing` and `pendingUpdate` in `tests/reviewCap.test.js` resize the stored files; the file runs in about 4 s.
- [x] The cap number lives beside the publish budget in config, and the tests read it from there. `REVIEW_CAP_MB` in `src/config/publishLimit.js`.
- [x] Each rule above was broken once and its test failed. 19 mutations of `src/middleware/reviewCap.js`, the size helpers, the model query, the route order and the cap number; each turned the expected test red, and the source was restored. Coverage of `reviewCap.js`: 100% statements and branches.
- [x] The glossary defines **Review cap**, and the internal server doc describes it. `GLOSSARY.md` (Moderation) and the "Review cap" section of `docs-internal/server.md`.

## Landed

**Not verified**

- None.

**For you**

- 🧭 The 429 sentence is "Your work waiting for review would pass 500 MB. Try again after a decision." An older client shows its generic error (client screens are out of scope).
- ⚠️ A names-only Resubmission brings back its old files without a check, once per rejection, as ruled. The server doc's "Review cap" section records it.
