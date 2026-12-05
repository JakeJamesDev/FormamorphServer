# 01: Move the settings lookup out of the controller

Status: ready-for-agent
Blocked by: None (can start immediately)
Recommended model: Claude Sonnet 5.5 (`claude-sonnet-5-5`)
Reasoning effort: medium
Model rationale: Sonnet by rule: a mechanical move with no open decision, and the untouched hosted AI suite checks the whole result. The in-repo example is any util that a controller and a report both import, such as the Hosted state util.

## What to build

The active settings lookup and the prompt size count live in a util. A util no longer imports a controller.

See "What moves" in the spec.

## Acceptance criteria

- [ ] The active settings lookup and the prompt size count are defined in a util, with the same behavior and the same doc comments.
- [ ] The paid report and the Hosted state controller import both from the util.
- [ ] No file under the utils folder imports the proxy controller.
- [ ] The proxy controller still exports the settings lookup, because the entitlement test imports it from there.
- [ ] No test file changed.
- [ ] The hosted AI test run time is reported before and after.
