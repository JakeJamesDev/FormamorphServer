# 07: Refused-request counts

Status: ready-for-agent
Blocked by: 05
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: high
Model rationale: High by rule: it adds a schema step and stores new data about every requester, guests included. A count that leaks a hash into the Summary or outlives 30 days can pass a narrow test.

## What to build

The server counts the requests it refuses, per network and UTC day. The daily Summary shows the five highest totals of the day, so a run of refused requests shows up as a number.

See "Refused-request counts" in the spec. The Telemetry Summary spec owns the Summary contract and agreed to this shape. Deploy only after the policy version from ticket 05 is live.

## Acceptance criteria

- [ ] A request answered with `401`, `403`, `404` or `429` adds one to its network's count for the UTC day, with one figure per status.
- [ ] The counter sits ahead of the global rate limit, so that limit's `429` is counted.
- [ ] Requests on the Formamorph AI path are not counted.
- [ ] Counts are held in memory and written once a minute. No refused request causes a database write of its own.
- [ ] A failed write is logged and dropped, and the request it came from is answered as normal.
- [ ] The counter has a flush, used by the tests and on shutdown.
- [ ] One schema step adds the table. The test setup clears it by name.
- [ ] The retention sweep deletes rows older than 30 days and returns the count. The period is its own constant.
- [ ] An internal setting stores the first counting day, written once.
- [ ] The daily Summary has `refusedRequests`: the five highest per-network totals of the end day, each with its four status figures. It has no comparison day and no mean.
- [ ] `refusedRequests` is null for a day before the first counting day or past retention, and an empty list for a counted day with no refused request.
- [ ] No network hash, address or account appears anywhere in the Summary JSON. A test searches the JSON for a stored hash.
- [ ] The existing `refusals` key is unchanged.
- [ ] The HTTP tests read today's row through the flush. The Summary tests seed rows for a past day.
- [ ] The count rule, the path exclusion, the retention and the null rule were each broken once and their tests failed.
- [ ] The glossary defines **Refused-request count**. The internal server doc describes the table, its 30 days, and the Summary key.

For you: after this lands, tell the Telemetry Summary spec session, so it adds the key to its spec.
