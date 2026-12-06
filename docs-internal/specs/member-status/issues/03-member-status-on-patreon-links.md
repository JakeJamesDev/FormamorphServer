# 03: Member status on Patreon links, with the weekly pending cancels

Status: ready-for-agent
Blocked by: 01
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: high
Model rationale: High by rule: it adds a schema step, stores new personal data, and has a `For you:` line. A wrong result in the unlink and erasure paths can pass the gates.

## What to build

Each **Patreon link** stores its member's **Member status** and **Paid-through date**. The weekly Summary lists each linked supporter in `pending_cancel` under a label, with its Tier, its tenure range, the day its paid access ends, and the last 14 days of Formamorph AI use.

The owner sees who is about to leave and what that supporter met in Formamorph AI, before the Tier drops. See "Patreon link", the **Pending cancels** bullet of "Summaries", and "Privacy policy" in the spec.

## Acceptance criteria

- [ ] One schema step adds two nullable columns to the link table: the Member status and the Paid-through date. The boot schema and smoke inventories include them.
- [ ] The link model is the one writer. The write that sets the Tier sets both fields in the same transaction. Reconcile and webhook code do not write them.
- [ ] A link whose member is absent from the list gets a null status and a null date. A failed read changes neither field.
- [ ] A change of the Member status alone writes no Tier change row.
- [ ] Unlink and erasure remove both fields with the row. A test for each reads the table after.
- [ ] An account merge keeps the fields of the kept link, and the merge tests pass.
- [ ] No Tier, entitlement, or `checked_at` differs from before this ticket. A supporter in `pending_cancel` keeps Formamorph AI.
- [ ] The weekly Summary has **Pending cancels**: one entry per link in `pending_cancel`, labeled `p1`, `p2`, ..., with the Tier, the tenure range, the Paid-through date as a day, and the same 14-day use figures as a canceled supporter.
- [ ] The entries hold no account, no Patreon user id, and no username. The Paid-through date has no time of day.
- [ ] The section is null with no recorded day, under the rule of the canceled supporters section.
- [ ] The tests drive the reconcile with the fake Patreon client and read the weekly Summary. They do not read the new columns, except the unlink and erasure tests.
- [ ] The privacy policy's "Linking Patreon" list names the two fields. Its AI assistant paragraph says a supporter who canceled and still has access is included under a label.
- [ ] The glossary updates **Patreon link** and **Erasure**.
- [ ] The internal server doc describes the deploy order: policy, then the schema step with a backup.

For you: read the new privacy policy text in the "Linking Patreon" section and the AI assistant paragraph, and decide whether this version needs a re-accept.
For you: after the deploy, compare one supporter's Paid-through date in the weekly report with the access end date that Patreon shows for a canceled member. The spec did not confirm that the two agree.
