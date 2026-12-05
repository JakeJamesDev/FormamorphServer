# 07: One shared fake upstream

Status: ready-for-human
Blocked by: 06
Recommended model: Claude Sonnet 5.5 (`claude-sonnet-5-5`)
Reasoning effort: medium
Model rationale: Sonnet by rule: pattern work with no open decision, and the suite checks the whole result. The in-repo example is the fake upstream that each hosted AI test file builds today.

## What to build

The HTTP tests that still need a socket upstream share one helper. A test author no longer copies a server into a file.

See ruling Q12 in the spec.

## Acceptance criteria

- [x] One helper in the test helpers starts a fake upstream, sets the upstream URL for the test, and closes the server afterward. `tests/fakeUpstream.js`: `useFakeUpstream` sets the URL per file; `startFakeUpstream` (Live, Paid) hands the URL to the tool and closes per test.
- [x] The helper covers what the remaining tests script today: a stream of chunks, a whole reply, a status, a stall and a dropped connection. `stream`, `whole`, `status`, `stall`, `silent`, `drop`, `byMode`; with `drop` broken, the three cut-off cases went red.
- [x] Every hosted AI test file that still needs a socket upstream uses the helper. None builds its own server. 12 files converted; grep finds no other upstream `createServer` except `hostedAiDrain.test.js`, left untouched by the spec session's ruling.
- [x] No assertion changed in any converted test. The diff changes no `expect` line.
- [x] The load tool keeps its own fake upstream. `src/utils/hostedLoad.js` is not in the diff.
- [x] No server stays open after a test file ends. The hosted AI test run time is reported before and after, set against the sum of the test times. A temporary `TCPServerWrap` count after each of the 15 files read 0, and read 1 with the close removed. Before: 18.6s wall, file times 38.46s against test times 38.44s. After: 10.2s wall, 36.14s against 36.12s. 283 tests both times.

## Landed

**Not verified**

- None.

**For you**

- Nothing for a player to judge.

**Notes**

- `hostedAiDrain.test.js` is the one exception to "none builds its own server": its upstream script is part of how it fills the socket.
- The shared `drop` cuts after 50 ms. The Retry and Paid cut-off cases used 30 ms before.
- `startFakeUpstream` leaves `HOSTED_AI_UPSTREAM_URL` alone, so Live and Paid still prove that the tool sets it: with that line removed, 45 of their 90 tests fail.
- The wall times come from single runs on a shared machine, so their difference is not a speed claim.
