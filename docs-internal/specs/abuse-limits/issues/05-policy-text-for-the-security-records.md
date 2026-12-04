# 05: Policy text for the security records

Status: ready-for-human
Blocked by: None (can start immediately)
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: high
Model rationale: High by rule: it has a `For you:` line. The text is a promise to players, and no gate checks that it matches what tickets 06, 07 and 09 build.

## What to build

The privacy policy file states what the server will keep and do once parts 2 and 3 ship. The text deploys first and changes nothing a reader sees until the owner publishes it.

See "Privacy policy" and "Deploy order" in the spec. The Tier history text is already in the file and stays.

## Acceptance criteria

- [x] The policy names a security log: the address of each request, kept 30 days. (Security records section and its delete paragraph.)
- [x] The policy names the refused-request counts: a count per network hash and day, for guests too, kept 30 days. (Security records section; AI refusals named as excluded.)
- [x] The retention list holds both 30-day lines. (Read in How long we keep things.)
- [x] The pause sentence names publish, update, comment and new likes, beside new accounts, feedback and reports. It says that sign-in and reading stay. (The Signal pause paragraph; "Everything else works as usual" kept.)
- [x] The sentence that a like can be taken back is unchanged. (`git diff` shows no change to it.)
- [x] No sentence left in the policy contradicts the new text. The line that rate limiting stores nothing stays true for rate limiting. (Three "does not store the address" sentences scoped; full-file read by the spec review.)
- [x] The "Last updated" date is left for the publish. (Line 1 untouched in the diff.)
- [x] The internal server doc has a once-only section for this effort's deploy order: part 1 with a database backup, then the publish, then part 2, then the Caddy change, then the alert level a week later. (Abuse Limits deploy order (once) in server.md; links to Reserved names deploy.)
- [x] That section says that tickets 06, 07 and 09 must not be deployed before the policy version is live. (The ⚠️ line that opens the section.)

For you: read the new policy text in the Signals, pause and retention parts, and decide whether this version needs a re-accept.

## Landed

**Not verified:**

- None. No gate reads the policy text; each criterion was checked by reading the file and the diff.

**For you:**

- For you: read the new policy text in the Signals, pause and retention parts, and decide whether this version needs a re-accept.
- Where to look in [privacy-policy.md](../../../../src/assets/policies/privacy-policy.md): the new Security records section, the pause paragraph in The Signal, the delete paragraph in Deleting your account, and the two retention lines. Three sentences now say what does not store the address: in The Signal, Liking while signed out, and The kind of network behind a like.
