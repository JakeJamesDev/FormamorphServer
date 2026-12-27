# 02: The Supporter-only window module

Status: ready-for-agent
Blocked by: 01
Recommended model: Claude Opus 5.6 (`claude-opus-5-6`)
Reasoning effort: high
Model rationale: Named risk, concurrency: the sweep, staff and Listing publish write the same window, and a wrong order makes private content public.

## What to build

One **Supporter-only window** module opens, changes and ends every window. The publish route, the staff route, the Mascot script and the hourly sweep all use it.

- A contest Entry can never get a window.
- Publish logs the end date of a new window.
- Ending a window unpins the listing.
- The sweep never ends a window that is still running.
- A failed cleanup never loses the log entry.

See "The module", "Open", "Change", "End", "The end-date rule", "Unchanged", "Docs" and "Testing Decisions" in the spec. Tests enter through the routes and the sweep. No test calls the module.

## Acceptance criteria

**The module**

- [ ] It owns every write to the flag, the end date, the expiry date and the schedule rows. The World model's functions for those writes are gone, with no reference left.
- [ ] Each action reads the listing and changes its rows in one transaction that takes the write lock at the start. No `await` is inside it. The content file moves last, inside it.
- [ ] The in-memory test database can't show the write lock. Check it with two connections to one scratch file, and record the result under "Landed".
- [ ] A content file that can't move answers `500` and changes nothing, when a window opens and when staff end one. The flag, the schedule rows, the pin, the log and the file's place stay as they were.
- [ ] The end-date rule is written once for a row and once as a query condition, side by side in the existing end-date helper. The three queries use that condition.

**Opening**

- [ ] The staff route refuses an Entry with `400` and the text "A contest entry cannot be Supporter-only". The row, the file and the log don't change. One test runs during the contest, and one after it is Decided.
- [ ] An Entry whose window has passed is refused a new one, and nothing changes.
- [ ] A withdrawn Entry can get a window.
- [ ] An Entry that already has a window can change its end date, and staff can end it.
- [ ] A publish logs Supporter-only on, pinned, end date, schedule, then Auto-approval, in that order. The end-date entry is there for a plain end date and for one that comes from a schedule.
- [ ] A new window after a passed one gives the same rows, pin and log entries with and without a sweep in between. Without a sweep, the content stays private throughout.

**Ending**

- [ ] Ending by staff and ending by the sweep both unpin the listing and log it. The sweep's entries have no actor. A listing that was not pinned gets no unpin entry.
- [ ] A pin set after the end date stays when the sweep runs. A pin set before it goes.
- [ ] Two windows are due, and staff open a new one on the second during the first one's cleanup. The new window stays, its content stays private, and no end entry is written for it.
- [ ] A listing that staff ended, or that was removed, during that same cleanup gets no second end entry.
- [ ] Supporter-only turned off after the end date but before the sweep opens the listing. The entries are the sweep's, with no actor.
- [ ] Cached copies that can't be listed: the window ends and its entry is written, for the sweep and for a staff end. Staff get `200`.
- [ ] A cached copy that can't be deleted gives the same result. The server log names the listing's ID in both cases.

**As today**

- [ ] The tests that the spec names under "Tests that change" are the only ones with new expected results. The other Supporter, Pin, Mascot script and Listing publish tests pass unchanged.
- [ ] Reply shapes and all other refusals keep their text, status and order.
- [ ] These tests were seen to fail before the change: the Entry refusal, the publish end date, both unpins, the copies that can't be listed, and the two due windows.

**Docs**

- [ ] The internal server docs name the Entry rule for both routes, the unpin with its rule for late pins, and the module. The Listing publish section says who logs what.

For you: after the deploy, open a pinned Supporter-only listing to everyone. Check that it drops to its normal place after a refresh, and that the Audit log shows both entries.
