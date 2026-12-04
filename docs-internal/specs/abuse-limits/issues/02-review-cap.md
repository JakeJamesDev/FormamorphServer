# 02: Review cap

Status: ready-for-agent
Blocked by: 01
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: medium
Model rationale: Medium by default: the rules are settled in the spec and each has an HTTP test. No in-repo example covers a size check before the parse, so Opus.

## What to build

One account can hold at most 500 MB in review. A publish or an update that would pass that total is refused with a reason the app can show, and nothing is written to disk.

See "Review cap" and "Order of checks" in the spec. The check sits after the ownership check that ticket 01 adds.

## Acceptance criteria

- [ ] Held bytes are the sizes on disk of the content file and the thumbnail file of each of the account's **Pending listings** and **Pending updates**.
- [ ] The check adds the request's declared length to the held bytes. Over 500 MB, the server answers `429` with `code: "REVIEW_FULL"`.
- [ ] The check runs before the body parse: a refused request with a body that is not JSON gets `REVIEW_FULL`, not the parser's `400`.
- [ ] A refused publish leaves no new file in storage.
- [ ] A request with no declared length counts as the parser's limit of 120 MB.
- [ ] A request that replaces held files subtracts what its target holds: an edit to a Pending listing, and an edit that joins a Pending update.
- [ ] A submission that is approved at once is never counted or refused. A staff account is never refused.
- [ ] A **Trusted author**'s **Resubmission** is counted, and so is a Trusted author's edit that joins a waiting update.
- [ ] A rejected listing does not count until a Resubmission.
- [ ] A world with six required dictionaries, each a Pending listing, passes under the cap.
- [ ] The tests put held files of real size on disk for seeded pending rows. They do not upload 500 MB.
- [ ] The cap number lives beside the publish budget in config, and the tests read it from there.
- [ ] Each rule above was broken once and its test failed.
- [ ] The glossary defines **Review cap**, and the internal server doc describes it.
