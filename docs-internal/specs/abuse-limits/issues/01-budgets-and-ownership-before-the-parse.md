# 01: Budgets and ownership before the parse

Status: ready-for-agent
Blocked by: None (can start immediately)
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: medium
Model rationale: Medium by default: a clear-scope change the HTTP tests check. It copies the live publish gate and its tests, but it moves an authorization rule into a shared helper, so Opus.

## What to build

An update by a caller who may not edit the listing is refused before the server parses the body. Updates and listing comments get their own budget per account. Staff pass every budget, the live publish budget included.

This ticket owns two shared pieces that later tickets use: the account limiter that skips staff, and the "may this account edit this listing" helper. See "Order of checks", "Budgets", and "Ownership before the parse" in the spec.

## Acceptance criteria

- [ ] The update route refuses a caller who is neither the author nor an account that can moderate that author, before the large parser runs. A body that is not JSON gets that refusal, not the parser's `400`.
- [ ] The route and the controller call one shared helper for the rule. A mod's update of another account's listing still passes.
- [ ] A listing that does not exist answers as it did before this ticket.
- [ ] Updates have a budget of 30 attempts per account per hour, apart from the publish budget. Refused attempts count. The 31st gets `429`, and a second account still passes.
- [ ] Listing comment create has a budget of 20 per account per 10 minutes, checked after sign-in and before the parser. The 21st gets `429`.
- [ ] Feedback replies are not counted by the comment budget.
- [ ] A staff account is never refused by the publish, update, or comment budget.
- [ ] Each number lives in a config module, and the tests read it from there.
- [ ] Each new guard was broken once and its test failed.
- [ ] The internal server doc lists the three budgets and the staff exemption.
