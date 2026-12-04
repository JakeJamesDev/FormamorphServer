# 04: Tier changes

Status: ready-for-human
Blocked by: 02
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: high
Model rationale: High by rule: it adds a schema step and changes erasure, and it stores new personal data. A wrong result in the removal paths can pass the gates.

## What to build

The server records each change of a Patreon link's Tier while the `tier_history` Setting is on. `npm run summary -- --kind weekly` prints how many supporters were new, linked, canceled, unlinked, upgraded, and downgraded in the last 7 full days and in the 7 before.

This ticket creates the `weekly` kind and the week helpers that tickets 05, 06, and 07 extend. Its schema step also creates the totals table that ticket 05 fills. See "Tier changes", "The weekly Summary", and the second bullet of "Privacy policy" in the spec.

## Acceptance criteria

- [x] One schema step adds the Tier change table and the long-format totals table. The test setup clears both by name. ✅ `tierHistory` step; bootSchema and smoke inventories; `tests/setup.js` clears `tier_changes` and `supporter_totals`.
- [x] A Tier change holds the Spend subject, the Tier before, the Tier after, the pledge start before the change, a cause, and the time. It holds no account. ✅ columns in `src/schema/steps/tierHistory.js`; the JSON-search test finds no subject, account, or pledge date.
- [x] The Patreon link model writes the row in the same transaction as the Tier write. Reconcile and webhook code do not write it. ✅ `replaceLink`, `removeLink`, `writeTier` each run as one transaction; reconcile and webhook only call the model.
- [x] A write that leaves the Tier the same stores nothing. A test runs the reconcile twice with no change. ✅ 'adds nothing for a reconcile that changes nothing, run twice' (sweep count 1); same-tier mutation goes red.
- [x] `tier_history` is a Setting, off by default. Nothing is stored while it is off. Turning it on stores the time; turning it off clears it. ✅ 'is off by default…', 'keeps the time when on is saved again, and clears it…', 'stores nothing while it is off' (sweep count).
- [x] A member who leaves the member list is one `canceled`. A Tier move up is `upgraded` and a move down is `downgraded`. ✅ 'counts a member who leaves the list as one canceled', 'counts a move up as upgraded and a move down as downgraded'.
- [x] An unlink is `unlinked`. Erasure of a linked supporter is also `unlinked`: erasure removes the link through the model inside its transaction. ✅ 'counts an unlink as unlinked', 'counts the erasure of a linked supporter as unlinked'; dropping the erasure unlink goes red.
- [x] A first link with a Tier is `linked`. A link stored with no Tier that gets its first Tier within 24 hours of its creation is also `linked`. ✅ per spec ruling 1 the 24-hour clock is gone: `link` only while the link never had a good read (`checked_at` null). 'counts a first link…', 'counts a link whose first read failed…', 'counts a new pledge from a linked free member as new'.
- [x] A relink of one Patreon user to another account counts as nothing. A relink of one account to another Patreon user counts the old subject as `unlinked`. ✅ 'counts nothing for a Patreon user who moves to another account', 'counts the old subject as unlinked when an account links another Patreon user'.
- [x] An account merge stores nothing, and the merge tests pass with the new tables. ✅ 'counts nothing for an account merge'; `tests/mergeUsers.test.js` green in the full suite.
- [x] The week's counts are the net change per Spend subject over the full 7 days. An ending webhook that the next read reverses counts as nothing, also when the two are on different UTC days. ✅ 'counts nothing in the week when the next read reverses it across midnight' (23:59:58 ending, read after midnight).
- [x] The cause of a subject's net change is the cause of its last change in the week. ✅ 'takes the cause of the last change…'; first-cause mutation goes red.
- [x] Changes before the first full UTC day after `tier_history` was turned on are not counted. The weekly section is null for a week that has no recorded day. ✅ 'does not count the day it was turned on', 'is null for a week with no recorded day…', 'reads a day past the 30-day row retention as not recorded'.
- [x] The retention sweep deletes Tier change rows older than 30 days and returns the count. The period is its own constant. ✅ 'deletes only Tier change rows past 30 days and returns the count'; `TIER_CHANGE_RETENTION_DAYS` in `config/tierHistory`.
- [x] The tests drive the reconcile and the webhook with an injected member list and check the weekly Summary. They do not read the new tables. ✅ `tests/tierChanges.test.js` reads only `buildSummary` and `sweepRetention`.
- [x] No Spend subject, account id, or pledge date appears anywhere in the weekly JSON. ✅ 'holds no Spend subject, account id, or pledge date'.
- [x] The privacy policy's Patreon section and retention list state the recording: each Tier change with the Patreon user id and the pledge start for 30 days, kept for those 30 days after an unlink or an account deletion, and daily counts with no id. ✅ Linking Patreon paragraph and retention line in `src/assets/policies/privacy-policy.md`; recipient line left to ticket 06 (ruling 5).
- [x] The glossary defines **Tier change** and updates **Patreon link** and **Erasure**. ✅ `GLOSSARY.md`.
- [x] The internal server doc describes the Setting and the deploy order: policy, then schema step with a backup, then the Setting. ✅ 'Tier history deploy (once)', Changing configuration row, and 'The `weekly` kind' in `docs-internal/server.md`.

For you: read the new privacy policy text, and decide whether this version needs a re-accept.

## Landed

**Not verified**

- None. Every criterion has a test or a doc line.

**For you**

- For you: read the new privacy policy text, and decide whether this version needs a re-accept. Look at the Linking Patreon section and the retention list in `src/assets/policies/privacy-policy.md`. The "Last updated" date is left for the publish.
- The deploy order is in `docs-internal/server.md` under "Tier history deploy (once)": policy, then the schema step with a backup, then `tier_history`.
