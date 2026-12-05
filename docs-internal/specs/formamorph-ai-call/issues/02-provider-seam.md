# 02: Provider seam with the real adapter

Status: ready-for-human
Blocked by: 01
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: medium
Model rationale: Medium by rule: a clear-scope change that the tests check. Two existing retry cases assert the `network` failure row, and one swaps the upstream URL while the suite runs, so a wrong error tag or a cached URL fails the suite.

## What to build

The proxy sends each Attempt through a provider adapter. The handler no longer calls the network itself. Players and usage rows see no change.

See "The provider seam" in the spec. Only the real adapter lands here. The scripted fake is ticket 05.

## Acceptance criteria

- [x] The adapter takes the upstream request body and an abort signal. It gives back a status and the raw byte chunks of the reply. *`fetchProvider(body, signal)` returns `{ status, chunks }`; the whole suite stays green through it.*
- [x] The adapter owns the request headers. It reads the upstream URL and the key on each send. *`hostedAiRetry` "names a connection that never opens" swaps the URL mid-suite and passes.*
- [x] The adapter cancels the body of a non-success reply before it reports the status. *Read in `fetchProvider`: `cancel()` is awaited before the return; the status-refusal retry cases pass.*
- [x] The adapter tags a failed connection and a body dropped during the read as one network error. The handler reads the tag, and no longer matches the network library's error messages. *`ProviderNetworkError`; `failureOf` checks only `instanceof`. Untagged errors, aborts included, rethrow as the same object.*
- [x] A usage row for a failed connection and for a dropped body still records `network`. *`hostedAiRetry` "names a dropped connection" and "names a connection that never opens" pass; with the tag disabled both fail (2 failed, 407 passed).*
- [x] The adapter has a module of its own. The provider balance monitor keeps its module. *`src/utils/hostedUpstream.js`; `src/utils/hostedProvider.js` unchanged.*
- [x] The handler receives the adapter from its own module scope for now. Ticket 04 passes it as an argument. *Module-scope `require` in the controller.*
- [x] No test file changed. *`git diff 718bb6a --stat` lists only the controller and the new module.*
- [x] The hosted AI test run time is reported before and after. *`npx vitest run tests/hostedAi`, 15 files, 409 tests: before 24.39 s on 718bb6a, after 17.69 s. The before run overlapped other load (setup 152 s vs 71 s), so the drop is noise, not a gain; the run is not slower.*

## Landed

**Not verified**

- None.

**For you**

- Optional: one `npm run live:hosted-ai --mode both` from the main checkout confirms the adapter against the real provider on the testing key.
