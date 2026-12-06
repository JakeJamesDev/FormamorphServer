# 03: Member status on Patreon links, with the weekly pending cancels

Status: ready-for-human
Blocked by: 01
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: high
Model rationale: High by rule: it adds a schema step, stores new personal data, and has a `For you:` line. A wrong result in the unlink and erasure paths can pass the gates.

## What to build

Each **Patreon link** stores its member's **Member status** and **Paid-through date**. The weekly Summary lists each linked supporter in `pending_cancel` under a label, with its Tier, its tenure range, the day its paid access ends, and the last 14 days of Formamorph AI use.

The owner sees who is about to leave and what that supporter met in Formamorph AI, before the Tier drops. See "Patreon link", the **Pending cancels** bullet of "Summaries", and "Privacy policy" in the spec.

## Acceptance criteria

- [x] One schema step adds two nullable columns to the link table: the Member status and the Paid-through date. The boot schema and smoke inventories include them. ✅ The `linkMemberStatus` step adds `member_status` and `paid_through`. `bootSchema` lists it, and its fresh-against-oldest shape test passes. The smoke inventory lists tables only, so it needed no change.
- [x] The link model is the one writer. The write that sets the Tier sets both fields in the same transaction. Reconcile and webhook code do not write them. ✅ `replaceLink` and `writeTier` in `PatreonLink` set both. Reconcile, webhook, and confirm pass `tierStateOf`, which now carries them, per the spec session's rulings.
- [x] A link whose member is absent from the list gets a null status and a null date. A failed read changes neither field. ✅ `tests/linkMemberStatus.test.js` "keeps through a failed read and clears when the member leaves the list". A COALESCE mutation turned it red.
- [x] A change of the Member status alone writes no Tier change row. ✅ `tests/linkMemberStatus.test.js` "changes no Tier": the week's `tierChanges` counts stay zero.
- [x] Unlink and erasure remove both fields with the row. A test for each reads the table after. ✅ `tests/linkMemberStatus.test.js` "removes both fields with the row on unlink" and "... on erasure" read `patreon_links`.
- [x] An account merge keeps the fields of the kept link, and the merge tests pass. ✅ `tests/linkMemberStatus.test.js` "keeps the fields of the kept link through an account merge", and `tests/mergeUsers.test.js` is green. The `sole` rule refuses a merge where both accounts hold a link.
- [x] No Tier, entitlement, or `checked_at` differs from before this ticket. A supporter in `pending_cancel` keeps Formamorph AI. ✅ Ticket 01's "change no Tier, entitlement, or checked_at" test passes with the new writer. `tests/linkMemberStatus.test.js` "changes no Tier" checks the entitlement.
- [x] The weekly Summary has **Pending cancels**: one entry per link in `pending_cancel`, labeled `p1`, `p2`, ..., with the Tier, the tenure range, the Paid-through date as a day, and the same 14-day use figures as a canceled supporter. ✅ `pendingCancels`. `tests/linkMemberStatus.test.js` "holds the Tier, tenure, Paid-through day, and the 14 days of use", plus the order and tenure tests. The date is stored as a UTC day, per the spec session's ruling.
- [x] The entries hold no account, no Patreon user id, and no username. The Paid-through date has no time of day. ✅ `tests/linkMemberStatus.test.js` "holds no account id, Patreon user ID, username, pledge date, or time of day".
- [x] The section is null with no recorded day, under the rule of the canceled supporters section. ✅ `tests/linkMemberStatus.test.js` "is null with recording off". A mutation turned it red.
- [x] The tests drive the reconcile with the fake Patreon client and read the weekly Summary. They do not read the new columns, except the unlink and erasure tests. ✅ In `tests/linkMemberStatus.test.js`, only the `leaving` block reads the table.
- [x] The privacy policy's "Linking Patreon" list names the two fields. Its AI assistant paragraph says a supporter who canceled and still has access is included under a label. ✅ `src/assets/policies/privacy-policy.md`: the membership state and the access end date. The AI assistant paragraph names the "p1" label.
- [x] The glossary updates **Patreon link** and **Erasure**. ✅ Both rows. **Paid-through date** now also says it is a UTC day.
- [x] The internal server doc describes the deploy order: policy, then the schema step with a backup. ✅ `docs-internal/server.md` "Member status on links deploy (once)", plus a Pending cancels reference section.

For you: read the new privacy policy text in the "Linking Patreon" section and the AI assistant paragraph, and decide whether this version needs a re-accept.
For you: after the deploy, compare one supporter's Paid-through date in the weekly report with the access end date that Patreon shows for a canceled member. The spec did not confirm that the two agree.

## Landed

**Not verified**

- None. `npm test` is green (57.8 s). Each new guard was broken once, and its test went red.

**For you**

- For you: read the new privacy policy text in the "Linking Patreon" section and the AI assistant paragraph, and decide whether this version needs a re-accept.
- For you: after the deploy, compare one supporter's Paid-through date in the weekly report with the access end date that Patreon shows for a canceled member. The spec did not confirm that the two agree.
- Deploy order: publish the policy first, then run `npm run backup` and deploy. See "Member status on links deploy (once)" in `docs-internal/server.md`.
