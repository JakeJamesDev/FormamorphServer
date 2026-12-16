# 05: Delete the dead suspended checks

Status: ready-for-agent
Blocked by: None (can start immediately)
Recommended model: Claude Sonnet 5.5 (`claude-sonnet-5-5`)
Reasoning effort: low
Model rationale: No decision open: five unreachable branches go, and the new changelog test copies the suspended-access suite's listing and comment cases.

## What to build

The five suspended checks in listing create, listing update, comment create, comment update and changelog changes are deleted. `protect` stays the one gate for those routes, and a suspended account sees the same refusal.

See "Callers" and "Seam 2: HTTP" in the spec.

## Acceptance criteria

- [ ] The five checks are gone. Each of those routes still uses plain `protect`.
- [ ] A new test proves the changelog create, update and delete routes refuse a suspended account through `protect`.
- [ ] The suspended-access suite's listing and comment cases pass with no edits.
