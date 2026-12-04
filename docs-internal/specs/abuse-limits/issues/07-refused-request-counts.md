# 07: Refused-request counts

Status: ready-for-human
Blocked by: 05
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: high
Model rationale: High by rule: it adds a schema step and stores new data about every requester, guests included. A count that leaks a hash into the Summary or outlives 30 days can pass a narrow test.

## What to build

The server counts the requests it refuses, per network and UTC day. The daily Summary shows the five highest totals of the day, so a run of refused requests shows up as a number.

See "Refused-request counts" in the spec. The Telemetry Summary spec owns the Summary contract and agreed to this shape. Deploy only after the policy version from ticket 05 is live.

## Acceptance criteria

- [x] A request answered with `401`, `403`, `404` or `429` adds one to its network's count for the UTC day, with one figure per status. (`refusedRequests.test.js` "adds one per refused request…"; `429` in `globalRateLimit.test.js`)
- [x] The counter sits ahead of the global rate limit, so that limit's `429` is counted. (`globalRateLimit.test.js` asserts `too_many: 2`; the counter moved after the limit turned it red)
- [x] Requests on the Formamorph AI path are not counted. ("does not count the Formamorph AI path": a `401` and a `404` under the mount)
- [x] Counts are held in memory and written once a minute. No refused request causes a database write of its own. ("writes nothing while it answers…": no `RefusedRequest.add` call before the flush)
- [x] A failed write is logged and dropped, and the request it came from is answered as normal. ("logs and drops a failed write…")
- [x] The counter has a flush, used by the tests and on shutdown. (tests call `flushRefusedRequests`; `server.js` flushes in the shutdown `exit`, checked by reading)
- [x] One schema step adds the table. The test setup clears it by name. (`bootSchema.test.js`, `smoke.test.js`, `tests/setup.js`)
- [x] The retention sweep deletes rows older than 30 days and returns the count. The period is its own constant. ("sweeps rows older than 30 days…"; `REFUSED_REQUEST_RETENTION_DAYS`)
- [x] An internal setting stores the first counting day, written once. ("records the first counting day once")
- [x] The daily Summary has `refusedRequests`: the five highest per-network totals of the end day, each with its four status figures. It has no comparison day and no mean. (`summaryRefusedRequests.test.js` top-five and tie-break cases)
- [x] `refusedRequests` is null for a day before the first counting day or past retention, and an empty list for a counted day with no refused request. (three cases in `summaryRefusedRequests.test.js`)
- [x] No network hash, address or account appears anywhere in the Summary JSON. A test searches the JSON for a stored hash. ("holds no network hash anywhere in the Summary")
- [x] The existing `refusals` key is unchanged. ("leaves the existing refusals key as it was")
- [x] The HTTP tests read today's row through the flush. The Summary tests seed rows for a past day. (as written)
- [x] The count rule, the path exclusion, the retention and the null rule were each broken once and their tests failed. (also the no-address rule, the counter position, the past-retention null and the tie-break; each restored)
- [x] The glossary defines **Refused-request count**. The internal server doc describes the table, its 30 days, and the Summary key. (`GLOSSARY.md` Moderation; `server.md` daily kind)

For you: after this lands, tell the Telemetry Summary spec session, so it adds the key to its spec.

## Landed

**Not verified**

- None unticked. The shutdown flush in `src/server.js` is checked by reading only: no test loads `server.js`.

**For you**

- For you: after this lands, tell the Telemetry Summary spec session, so it adds the key to its spec.
- Deploy only after the policy version from ticket 05 is live (`docs-internal/server.md`, Abuse Limits deploy order).
