# 04: Tier changes

Status: ready-for-agent
Blocked by: 02
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: high
Model rationale: High by rule: it adds a schema step and changes erasure, and it stores new personal data. A wrong result in the removal paths can pass the gates.

## What to build

The server records each change of a Patreon link's Tier while the `tier_history` Setting is on. `npm run summary -- --kind weekly` prints how many supporters were new, linked, canceled, unlinked, upgraded, and downgraded in the last 7 full days and in the 7 before.

This ticket creates the `weekly` kind and the week helpers that tickets 05, 06, and 07 extend. Its schema step also creates the totals table that ticket 05 fills. See "Tier changes", "The weekly Summary", and the second bullet of "Privacy policy" in the spec.

## Acceptance criteria

- [ ] One schema step adds the Tier change table and the long-format totals table. The test setup clears both by name.
- [ ] A Tier change holds the Spend subject, the Tier before, the Tier after, the pledge start before the change, a cause, and the time. It holds no account.
- [ ] The Patreon link model writes the row in the same transaction as the Tier write. Reconcile and webhook code do not write it.
- [ ] A write that leaves the Tier the same stores nothing. A test runs the reconcile twice with no change.
- [ ] `tier_history` is a Setting, off by default. Nothing is stored while it is off. Turning it on stores the time; turning it off clears it.
- [ ] A member who leaves the member list is one `canceled`. A Tier move up is `upgraded` and a move down is `downgraded`.
- [ ] An unlink is `unlinked`. Erasure of a linked supporter is also `unlinked`: erasure removes the link through the model inside its transaction.
- [ ] A first link with a Tier is `linked`. A link stored with no Tier that gets its first Tier within 24 hours of its creation is also `linked`.
- [ ] A relink of one Patreon user to another account counts as nothing. A relink of one account to another Patreon user counts the old subject as `unlinked`.
- [ ] An account merge stores nothing, and the merge tests pass with the new tables.
- [ ] The week's counts are the net change per Spend subject over the full 7 days. An ending webhook that the next read reverses counts as nothing, also when the two are on different UTC days.
- [ ] The cause of a subject's net change is the cause of its last change in the week.
- [ ] Changes before the first full UTC day after `tier_history` was turned on are not counted. The weekly section is null for a week that has no recorded day.
- [ ] The retention sweep deletes Tier change rows older than 30 days and returns the count. The period is its own constant.
- [ ] The tests drive the reconcile and the webhook with an injected member list and check the weekly Summary. They do not read the new tables.
- [ ] No Spend subject, account id, or pledge date appears anywhere in the weekly JSON.
- [ ] The privacy policy's Patreon section and retention list state the recording: each Tier change with the Patreon user id and the pledge start for 30 days, kept for those 30 days after an unlink or an account deletion, and daily counts with no id.
- [ ] The glossary defines **Tier change** and updates **Patreon link** and **Erasure**.
- [ ] The internal server doc describes the Setting and the deploy order: policy, then schema step with a backup, then the Setting.

For you: read the new privacy policy text, and decide whether this version needs a re-accept.
