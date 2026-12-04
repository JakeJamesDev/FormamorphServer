# 01: Budgets and ownership before the parse

Status: ready-for-human
Blocked by: None (can start immediately)
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: medium
Model rationale: Medium by default: a clear-scope change the HTTP tests check. It copies the live publish gate and its tests, but it moves an authorization rule into a shared helper, so Opus.

## What to build

An update by a caller who may not edit the listing is refused before the server parses the body. Updates and listing comments get their own budget per account. Staff pass every budget, the live publish budget included.

This ticket owns two shared pieces that later tickets use: the account limiter that skips staff, and the "may this account edit this listing" helper. See "Order of checks", "Budgets", and "Ownership before the parse" in the spec.

## Acceptance criteria

- [x] The update route refuses a caller who is neither the author nor an account that can moderate that author, before the large parser runs. A body that is not JSON gets that refusal, not the parser's `400`. Verified: "refuses a stranger with 403, even for a body that is not JSON" in `tests/listingBudgets.test.js`.
- [x] The route and the controller call one shared helper for the rule. A mod's update of another account's listing still passes. Verified: `canEditListing` in `src/config/roles.js`, called by `middleware/listingEditor.js` and `updateWorld`; "lets a mod update another account's listing".
- [x] A listing that does not exist answers as it did before this ticket. Verified: same 404 body, now before the parse (spec ruling 2); "answers a missing listing with 404 World not found" and the two 404 tests after it.
- [x] Updates have a budget of 30 attempts per account per hour, apart from the publish budget. Refused attempts count. The 31st gets `429`, and a second account still passes. Verified: "the update budget" tests: 29 refused attempts count, the 31st gets 429, a second account and a publish still pass.
- [x] Listing comment create has a budget of 20 per account per 10 minutes, checked after sign-in and before the parser. The 21st gets `429`. Verified: "the listing comment budget" tests, including 429 before the parser and 401 before the parser.
- [x] Feedback replies are not counted by the comment budget. Verified: "does not count feedback replies, and does not refuse them".
- [x] A staff account is never refused by the publish, update, or comment budget. Verified: "staff and the listing budgets": 31 publishes, 31 updates, 21 comments all pass.
- [x] Each number lives in a config module, and the tests read it from there. Verified: `config/publishLimit` and `config/commentLimit`; the tests import `PUBLISH_LIMIT`, `UPDATE_LIMIT`, `COMMENT_LIMIT`.
- [x] Each new guard was broken once and its test failed. Verified: seven mutations (ownership off, update budget off, comment budget off, staff skip off, mods lose edit, missing listing falls through, comment sign-in after parser); each turned 1 to 3 tests red; source restored.
- [x] The internal server doc lists the three budgets and the staff exemption. Verified: "Listing budgets" in `docs-internal/server.md`.

## Landed

**Not verified**

- None.

**For you**

- Nothing to judge by hand. After the deploy, a staff bulk publish or update should never get a `429`.

Follow-up seen, not fixed: the same owner-or-moderator check is still inline in `setSpoilerStatus`, `deleteWorld`, `withdrawEntry`, `relationshipController` and `changelogController`. They could call `canEditListing`.
