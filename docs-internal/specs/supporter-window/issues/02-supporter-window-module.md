# 02: The Supporter-only window module

Status: ready-for-human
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

- [x] It owns every write to the flag, the end date, the expiry date and the schedule rows. The World model's functions for those writes are gone, with no reference left. (only src/models/SupporterOnlyWindow.js writes them; searched src, tests and docs)
- [x] Each action reads the listing and changes its rows in one transaction that takes the write lock at the start. No `await` is inside it. The content file moves last, inside it. (`turnOn` and `end`; without either transaction, or with the file moved first in either, a test fails; `a row write that fails`, 2 tests)
- [x] The in-memory test database can't show the write lock. Check it with two connections to one scratch file, and record the result under "Landed". (two connections, result below)
- [x] A content file that can't move answers `500` and changes nothing, when a window opens and when staff end one. The flag, the schedule rows, the pin, the log and the file's place stay as they were. (`a content file that cannot move`, 3 tests: a window opens, staff end one, and the sweep)
- [x] The end-date rule is written once for a row and once as a query condition, side by side in the existing end-date helper. The three queries use that condition. (src/utils/supporterWindow.js; `comes exactly at the end date, for the sweep and for the entitlement lists`)

**Opening**

- [x] The staff route refuses an Entry with `400` and the text "A contest entry cannot be Supporter-only". The row, the file and the log don't change. One test runs during the contest, and one after it is Decided. (`is refused a window while its contest runs, …` and `is refused a window after its contest is Decided, …`)
- [x] An Entry whose window has passed is refused a new one, and nothing changes. (`is refused a new window when an old one has passed, and nothing changes`)
- [x] A withdrawn Entry can get a window. (`can get a window once it is withdrawn`)
- [x] An Entry that already has a window can change its end date, and staff can end it. (`that already has a window can change its end date, and staff can end it`)
- [x] A publish logs Supporter-only on, pinned, end date, schedule, then Auto-approval, in that order. The end-date entry is there for a plain end date and for one that comes from a schedule. (`holds a plain end date, after the pin`; `come in order, with the Auto-approval last` in `listingPublish.test.js` for a schedule)
- [x] A new window after a passed one gives the same rows, pin and log entries with and without a sweep in between. Without a sweep, the content stays private throughout. (`gives the same result with and without a sweep in between`, 2 tests)

**Ending**

- [x] Ending by staff and ending by the sweep both unpin the listing and log it. The sweep's entries have no actor. A listing that was not pinned gets no unpin entry. (`the end of a window`, its first 3 tests)
- [x] A pin set after the end date stays when the sweep runs. A pin set before it goes. (`by the sweep keeps a pin …` and `by the sweep takes a pin …`)
- [x] Two windows are due, and staff open a new one on the second during the first one's cleanup. The new window stays, its content stays private, and no end entry is written for it. (`keeps a new window, with its content private and no end entry for it`)
- [x] A listing that staff ended, or that was removed, during that same cleanup gets no second end entry. (`writes no second end entry for a listing that staff ended` and `… removed`)
- [x] Supporter-only turned off after the end date but before the sweep opens the listing. The entries are the sweep's, with no actor. (`is the date’s when staff turn it off after the date and before the sweep`)
- [x] Cached copies that can't be listed: the window ends and its entry is written, for the sweep and for a staff end. Staff get `200`. (`because they cannot be listed`, staff and sweep)
- [x] A cached copy that can't be deleted gives the same result. The server log names the listing's ID in both cases. (`because they cannot be deleted`, staff and sweep; both check the log for the ID)

**As today**

- [x] The tests that the spec names under "Tests that change" are the only ones with new expected results. The other Supporter, Pin, Mascot script and Listing publish tests pass unchanged. (3 expected results changed, in `supporterEndDate.test.js` and `listingPublish.test.js`; the full suite passes)
- [x] Reply shapes and all other refusals keep their text, status and order. (the existing suites pass unchanged; `hears about a bad end date first`)
- [x] These tests were seen to fail before the change: the Entry refusal, the publish end date, both unpins, the copies that can't be listed, and the two due windows. (all failed on fd4cdb5; 18 of the first 27 new tests did)

**Docs**

- [x] The internal server docs name the Entry rule for both routes, the unpin with its rule for late pins, and the module. The Listing publish section says who logs what. (docs-internal/server.md)

For you: after the deploy, open a pinned Supporter-only listing to everyone. Check that it drops to its normal place after a refresh, and that the Audit log shows both entries.

## Landed

**Write lock check** (two connections to one scratch file; the second one tried to write at the module's first read)

- Open, change, end by staff, open again and end by date: the second connection got `SQLITE_BUSY` each time.
- With the lock held by the second connection, the module waited for its full timeout, then failed. The flag did not change.
- Control, without the lock at the start: the second connection's write went through in all five actions.

**Mutation check:** 22 faults were put into the code one at a time. Each one now fails a test. Three passed at first, so `changes nothing on a pinned listing that has no window` and the 2 tests in `a row write that fails` were added.

**Review:** both agents ran. Spec found nothing to fix. Standards found two statements about the sweep that were no longer true, in a comment and in the server docs. Both are corrected.

**Not verified**

- An Entry released by a canceled contest has no test of its own. The code reads the same column as for a withdrawn Entry.
- The write lock has no test in the suite. The check above was run by hand.

**For you**

- After the deploy, open a pinned Supporter-only listing to everyone. Check that it drops to its normal place after a refresh, and that the Audit log shows both entries.
