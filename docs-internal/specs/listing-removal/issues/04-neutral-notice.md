# 04: Neutral notice for a removed target

Status: ready-for-agent
Blocked by: None (can start immediately)
Recommended model: Claude Sonnet 5.6 (`claude-sonnet-5-6`)
Reasoning effort: low
Model rationale: No decision is open, the spec gives the exact text, the existing Reports tab test is the example to extend, and it touches a few files.
Repo: Formamorph

## What to build

In the Reports tab, a Report whose target is gone no longer says that the author deleted it.

See "Client" in the spec. The change can ship before or after the server tickets.

## Acceptance criteria

- [ ] A flagged Report with a snapshot shows "It was removed. Use the snapshot below to decide."
- [ ] A flagged Report with no snapshot shows only "It was removed."
- [ ] Neither one shows a **View** button. A Report that is not flagged still does.
- [ ] The code comments that say the author removed the content, or that the account still exists, are correct.
- [ ] The client changelog has an entry for the change.
