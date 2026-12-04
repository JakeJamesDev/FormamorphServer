# 06: Wider address pause

Status: ready-for-agent
Blocked by: 01, 05
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: medium
Model rationale: Medium by default: it mounts the existing pause check on more routes, with the address pause tests as the example. The like take-back is a promise in the policy, so Opus.

## What to build

A paused network is refused on publish, update, listing comment create, and a new like. It keeps sign-in and reading, and a like can always be taken back.

See "Address pause" and "Order of checks" in the spec. Deploy only after the policy version from ticket 05 is live.

## Acceptance criteria

- [ ] On a paused network, publish, update and listing comment create answer `403` with `code: "ADDRESS_BLOCKED"` and `until`.
- [ ] On those three routes the pause runs after sign-in and before any body parse.
- [ ] A new like from a paused network is refused on the account route and on the guest route.
- [ ] A press that takes a like back passes on a paused network, for an account and for a guest. The guest take-back still runs ahead of every guard.
- [ ] A signed-in staff account passes the pause on publish, update, comment and the account like route.
- [ ] Sign-in, reads and downloads from a paused network pass.
- [ ] The refusal message no longer lists the actions.
- [ ] Each route's guard was broken once and its test failed, and so was the take-back rule.
- [ ] The glossary defines **Address pause** with the actions it covers. The internal server doc's pause section lists them.
