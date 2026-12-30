# 06: Keep an answer a draft when a rejection is undone and a correction was left out

Status: ready-for-human
Source: close review 2026-12-30: the user's own Mark solved puts an approved answer back in use although their correction was left out
Blocked by: 05
Recommended model: Claude Sonnet 5.6 (`claude-sonnet-5-6`)
Reasoning effort: medium
Model rationale: Default rule: the fault has a reproduction, the spec settles the behavior, and the left-out helper of ticket 01 exists. No named risk.

## What to build

The user approves a Saved answer, then reopens the thread, which rejects the answer. They post a correction, and the check marks it explicit. They press Mark solved. Today the old answer is in use at once and counts as approved. The summary that follows never saw the correction, but its text is in use too, and the Staff post has no line about it.

After this ticket, that answer is a draft, and its Staff post says what was left out.

See "Step 1: the small fix" in the spec, the three points about taking back a rejection. No schema change.

The restore gives the answer its state from before, and sets the point of the user's decision to the newest post. So the left-out rule then skips the correction. A judgment between the correction and the press can reach the same end on another path, because a rejected answer keeps its prior state.

## Acceptance criteria

- [x] An approved answer is rejected by the user's reopening. The user posts a correction that the check marks explicit, then presses Mark solved. The answer is a draft without their ✅ before the summary runs and after it. Its Staff post then shows the explicit line. (gives a draft after the reopening, with the button)
- [x] The same holds for ❌ on the Staff post in place of the reopening, and for the user's ✅ in the thread in place of the button. (gives a draft after ❌ on the staff post... and after ✅ in the thread)
- [x] The same holds when the correction is only an image that was not read. The Staff post then shows the image line. (gives a draft when the correction is an image that no read could read)
- [x] The same holds when the hourly run judged the thread between the correction and the press and left the answer rejected: with no new text, and with an unsolved verdict. It holds for an answer that was in use without the user's ✅ too. (the four "after an hourly run with ..." tests)
- [x] A left-out post from before the rejection counts too when neither a judgment nor the user's ✅ had covered it. It still counts after a second rejection. ("before the rejection that no judgment covered" and "still counts that post after a second rejection")
- [x] With an explicit correction and a readable one, the summary holds the readable one, and the answer is a draft. (gives a draft that holds the readable correction beside the explicit one)
- [x] With only a readable correction, the new text is in use and approved, as today. (puts the new text of a readable correction in use, approved)
- [x] With no new post, the undone rejection brings the approved answer back, as today, and makes no model call. A left-out post that the user's earlier ✅ covered does not change this. (brings the approved answer back with no model call when the ✅ covered a left-out post)
- [x] The user's ✅ on the Staff post puts the draft in use. (puts the draft in use on ✅ on the staff post)
- [x] `docs-internal/server.md` says that taking back a rejection gives a draft when a post of the user was left out. (read in server.md)

## Landed

**Not verified:** none.

**For you:**

- A correction whose check ends after the press lets the old approval return. Known limit in the spec; not reproduced.
