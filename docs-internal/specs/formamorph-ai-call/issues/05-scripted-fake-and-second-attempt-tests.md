# 05: Scripted fake and second-Attempt tests

Status: ready-for-human
Blocked by: 04
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: high
Model rationale: High by rule: it touches test selection. It deletes HTTP cases, and a replacement that asserts less than the case it replaced passes every gate.

## What to build

A test author runs a Call with no socket. The scripted fake provider and a recording reply exist, fake timers are proved on one idle case, and the second-Attempt cases run on the Call module's interface.

See "The provider seam" and "Testing Decisions" in the spec.

## Acceptance criteria

- [x] The scripted fake takes one script per Attempt, and the last script repeats. Scripts cover: a stream of chunks, a whole reply, a refused status, a stall, a dropped body, an unreachable provider, and a held stream that the test feeds by hand. `scriptedProvider(...scripts)` in `tests/hostedCallFakes.js`: `stream`, `whole`, `refused`, `stall`, `drop`, `unreachable`, `held`, plus `silent` (no status until abort) for the idle cases.
- [x] The fake records each send's body and whether its signal was aborted. `provider.sends[n].body` (a JSON copy) and `.aborted` (the signal fired before the script finished).
- [x] A recording reply collects the *admitted* turn id and every *write*, and can return a pending promise to act as a full socket. `recordingReply()`: `admitted`, `writes`, `text`; `fill()` makes writes pend until drained, checked by a throwaway probe test that was not committed.
- [x] The fake and the recording reply live with the test helpers, not in the source tree. `tests/hostedCallFakes.js`.
- [x] Module tests use the scratch database and assert on real usage rows and on held slots. `tests/hostedCall.test.js` reads `hosted_usage` and `hosted_pause`; the slot, per-minute and turn-cap cases run a second Call against the first.
- [x] Module tests set the upstream URL, the key and the user secret. `beforeAll` sets all three; the URL is `127.0.0.1:1`, so a leak to the real adapter fails.
- [x] One idle limit case runs with faked timers and no real wait. It lands first. If faked timers cannot drive it, that is reported to the spec session before more cases move. "applies the idle clock to the second Attempt too" landed alone in commit 8d1e02a, with the 999/1000 ms boundary checked.
- [x] Every second-Attempt case of the retry test file runs on the module's interface, with the same assertions on reply text, usage rows and what the provider received. 48 HTTP rows moved; the Spec review paired each one and found none weaker. Statuses map to outcomes per ruling Q1.
- [x] Each deleted HTTP case is listed in the landing notes beside the module test that replaced it. See "Moved cases" below.
- [x] These stay as HTTP tests: the two `network` failure cases, client disconnect, and any case that asserts a header, a status or a Refusal total. Kept: both `network` cases, both client-disconnect cases, "records no failure when the client leaves", and one streamed thinking stop end to end (ruling Q1b). Status and header asserts moved as outcomes per ruling Q1; the HTTP pins are listed below.
- [x] Three moved cases were each broken once in the module and their new tests failed: the second Attempt after a write, the thinking stop, and the settle of a stopped Attempt. Dropping `wrote` from the retry check: 3 red. Letting a stream thinking frame end the hold: 17 red. Settling the stopped Attempt with `stopped` 0: 19 red. Source restored each time.
- [x] The run time of the retry tests is reported before and after. Before: `hostedAiRetry.test.js` 65 tests, 14.46s (tests 11.86s). After: retry 17 tests, 3.14s (tests 1.97s); `hostedCall.test.js` 49 tests, about 4.8s (tests about 3.5s, mostly user creation); both together 5.08s.

## Landed

**Moved cases** (`tests/hostedAiRetry.test.js` → `tests/hostedCall.test.js`)

| HTTP case | Module test |
|---|---|
| thinking: stops a stream … by enabled false | thinking on a stream: same row (the effort none row stays HTTP too) |
| thinking: also stops on `reasoning_content` | thinking on a stream: same |
| thinking: forwards thinking at once with thinking on / no reasoning field (2 rows) | thinking on a stream: same 2 rows |
| thinking: never retries after forwarded thinking on a model with thinking on … | thinking on a stream: makes no second Attempt after forwarded thinking … ends as Broken |
| thinking: does not stop on thinking that follows reply text | thinking on a stream: same |
| thinking: treats a frame with thinking and reply text as the reply | thinking on a stream: same |
| a stream that fails before any reply text: retries after … (6 rows) | a stream that fails before any write: makes a second Attempt after … (6 rows; a dropped connection is `drop`) |
| … answers a failed retry as upstream_error … and hides the frames | … answers a failed second Attempt as upstream_error … and writes nothing |
| … answers as upstream_error when both attempts think | … answers as upstream_error when both Attempts think |
| after reply text: does not retry after an error frame … | after a write: makes no second Attempt after an error frame, and ends Broken |
| after reply text: does not retry after a dropped connection … | after a write: makes no second Attempt after a dropped body, and ends Broken |
| after reply text: still retries when reply text and an error arrive in one chunk … | after a write: still makes a second Attempt … in one chunk … |
| after reply text: forwards a clean end as today | after a write: forwards a stream that ends with reply text and no [DONE] |
| a non-streamed call: retries once when it returns thinking with no reply text | a whole Call: makes a second Attempt once when the first returns thinking … |
| a non-streamed call: answers upstream_error when the retry returns thinking again | a whole Call: … when the second Attempt returns thinking again |
| a non-streamed call: does not retry with … (4 rows) | a whole Call: makes no second Attempt with … (4 rows) |
| a non-streamed call: does not retry an upstream refusal … | a whole Call: makes no second Attempt after a refused status … |
| a non-streamed retry that fails: … after … (3 rows) | a whole Call: … marks the second Attempt stopped after … (3 rows; a dropped connection is `unreachable`) |
| a non-streamed call that fails outright: … when the connection drops | a whole Call: … with no second Attempt when the provider is unreachable |
| limits: holds the same parallel slot through the retry, and frees it after | limits through a second Attempt: holds the same parallel slot … |
| limits: takes one per-minute count for a retried call | limits through a second Attempt: … for a Call with a second Attempt |
| limits: takes one turn-cap slot for a retried call | limits through a second Attempt: … for a Call with a second Attempt |
| limits: keeps the turn-cap slot when both attempts fail | limits through a second Attempt: same |
| limits: gives each attempt a fresh idle clock | limits through a second Attempt: same (faked timers) |
| limits: applies the idle clock to the retry too | diagnostics across Attempts: applies the idle clock to the second Attempt too (faked timers) |
| limits: sends no retry past the turn limit … | limits through a second Attempt: makes no second Attempt past the turn limit … (faked timers) |
| limits: sends no retry on a day its reservation would pause … | limits through a second Attempt: makes no second Attempt on a day its Reservation would pause … |
| spend: counts a stopped attempt on the day and off the allowance | spend across Attempts: same |
| spend: leaves a failed retry off the allowance too, and on the day | spend across Attempts: … a failed second Attempt … |
| spend: keeps stopped attempts out of the recent turn costs | spend across Attempts: same |
| spend: settles the retry from its own usage and output … | spend across Attempts: settles the second Attempt from its own usage … |
| spend: settles the stopped attempt before the retry reserves | spend across Attempts: … before the second Attempt reserves |
| diagnostics: names the status of an upstream refusal, on both attempts of a stream | diagnostics across Attempts: names the status of a refused status, on both Attempts … |
| diagnostics: names an error inside a reply, without its text | diagnostics across Attempts: same |
| diagnostics: names an attempt stopped for thinking, and clears it all for the retry | diagnostics across Attempts: … for the second Attempt |
| diagnostics: does not carry the idle limit into a retry that fails another way | diagnostics across Attempts: same (faked timers) |
| diagnostics: names the idle limit, and leaves it off a retry that streams | diagnostics across Attempts: same (faked timers) |

**Outcome map still pinned over HTTP** (ruling Q1a)

- Streamed → 200 and the stream: `hostedAiProxy.test.js` "passes a stream through unchanged".
- Whole → 200 and the raw body: `hostedAiProxy.test.js` "returns a non-streamed reply unchanged".
- Refusal `upstream_error` → 502 and its body: `hostedAiProxy.test.js` "refuses with upstream_error and never forwards the upstream error body".
- Broken → the SSE error tail: `hostedAiProxy.test.js` "ends with an SSE error event when the upstream fails after the headers".
- Refusal `rate_limited` → 429: `hostedAiLimits.test.js` "refuses a call past the limit with rate_limited …".
- Refusal `turn_expired` → 409 and its body: `hostedAiMetering.test.js` "refuses a turn past its time limit".
- Turn id → the turn header: `hostedAiMetering.test.js` "issues a turn id on a first call and keeps it on the calls that carry it".

**Not verified**

- Nothing left unticked.

**For you**

- Nothing to judge by eye: this ticket changes tests only.
