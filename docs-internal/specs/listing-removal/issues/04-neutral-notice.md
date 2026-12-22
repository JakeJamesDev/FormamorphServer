# 04: Neutral notice for a removed target

Status: ready-for-human
Base: b454d1c45
Blocked by: None (can start immediately)
Recommended model: Claude Sonnet 5.6 (`claude-sonnet-5-6`)
Reasoning effort: low
Model rationale: No decision is open, the spec gives the exact text, the existing Reports tab test is the example to extend, and it touches a few files.
Repo: Formamorph

## What to build

In the Reports tab, a Report whose target is gone no longer says that the author deleted it.

See "Client" in the spec. The change can ship before or after the server tickets.

## Acceptance criteria

- [x] A flagged Report with a snapshot shows "It was removed. Use the snapshot below to decide." (`ReportsTab.test.tsx`, "says so when the content was removed")
- [x] A flagged Report with no snapshot shows only "It was removed." (`ReportsTab.test.tsx`, "points to no snapshot")
- [x] Neither one shows a **View** button. A Report that is not flagged still does. (both tests above, and "still offers View")
- [x] The code comments that say the author removed the content, or that the account still exists, are correct. (read the diff of `ReportsTab.tsx` and `contentReports.ts`)
- [x] The client changelog has no entry: the Reports tab is a staff tool, and the changelog rules leave staff tools out. (the diff has no changelog file)

## Landed

The diff is under 100 lines and the effort is low, so the session's own review replaced the review agents.

**Not verified**

- Every criterion is ticked. I did not check the notice in the browser; the component tests read the DOM.

**For you**

- Nothing.
