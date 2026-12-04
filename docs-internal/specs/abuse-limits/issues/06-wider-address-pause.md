# 06: Wider address pause

Status: ready-for-human
Blocked by: 01, 05
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: medium
Model rationale: Medium by default: it mounts the existing pause check on more routes, with the address pause tests as the example. The like take-back is a promise in the policy, so Opus.

## What to build

A paused network is refused on publish, update, listing comment create, and a new like. It keeps sign-in and reading, and a like can always be taken back.

See "Address pause" and "Order of checks" in the spec. Deploy only after the policy version from ticket 05 is live.

## Acceptance criteria

- [x] On a paused network, publish, update and listing comment create answer `403` with `code: "ADDRESS_BLOCKED"` and `until`. Test "refuses publish, update and listing comments from a paused network".
- [x] On those three routes the pause runs after sign-in and before any body parse. Tests "refuses those three before the parser reads the body" (non-JSON body gets 403) and "asks for sign-in before it checks the pause" (401).
- [x] A new like from a paused network is refused on the account route and on the guest route. Tests "refuses a new account like…" and "refuses a new guest like…, even with a staff token".
- [x] A press that takes a like back passes on a paused network, for an account and for a guest. The guest take-back still runs ahead of every guard. Tests "…lets the like be taken back" and "lets a guest take a like back from a paused network, ahead of every guard" (switch off, mark gone).
- [x] A signed-in staff account passes the pause on publish, update, comment and the account like route. Test "lets a staff account publish, update, comment and like from a paused network".
- [x] Sign-in, reads and downloads from a paused network pass. Test "keeps sign-in, reads and downloads open on a paused network" (login, list, detail, `/content`, comments).
- [x] The refusal message no longer lists the actions. Test "does not list the paused actions in its message".
- [x] Each route's guard was broken once and its test failed, and so was the take-back rule. Seven mutations (publish, update, comment, account like, guest like, take-back rule, pause before sign-in) each turned the named tests red; each file restored byte for byte.
- [x] The glossary defines **Address pause** with the actions it covers. The internal server doc's pause section lists them. `GLOSSARY.md` Moderation table; `docs-internal/server.md` "Address pauses deploy (once)".

## Landed

**Not verified**

- None.

**For you**

- Deploy only after the policy version from ticket 05 is live (server doc, "Deploy order", part 2).
