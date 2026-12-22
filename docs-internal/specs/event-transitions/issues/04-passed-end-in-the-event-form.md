# 04: Passed end in the Event form

Status: ready-for-agent
Blocked by: None (can start immediately)
Recommended model: Claude Sonnet 5.6 (`claude-sonnet-5-6`)
Reasoning effort: low
Model rationale: No decision is open, the form's read-only start and its test are the example to copy, the form tests check the result, and it touches a few files.
Repo: formamorph
Repo note: The Event form in the Events tab.

## What to build

When an admin edits a Contest in Judging, the form shows the end as read-only and says why. A text edit still saves. The admin no longer meets the server's refusal for a moved end.

See "The app" in the spec. It works with the released server too, so it doesn't wait for the other tickets.

## Acceptance criteria

- [ ] When the form opens on an Event whose end has passed, the end is read-only, with the hint "The end has passed, so it can’t change". It uses the same parts as the read-only start.
- [ ] That edit leaves the end out of what it sends.
- [ ] A running or scheduled Event still shows an editable end and sends it.
- [ ] The form decides this when it opens. When the end passes while the form is open, a changed end is still sent, and a refusal from the server shows with the form still open.
- [ ] The list still offers Edit for the same Events as today.
- [ ] Frames: `.scratch/frames/event-form-end-passed.png` and `.scratch/frames/event-form-running.png`, in the dark theme at the desktop width.
