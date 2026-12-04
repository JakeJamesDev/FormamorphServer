# Spec: Sign-In Name Match (server)

Status: done
Status note: Closed 2026-12-03. Tickets 01 and 02 landed here (879fd49, cf025ab); the client spec holds the close record. The full suite was red on time under load (7 tests in 5 files); those files pass alone.

Client side: the formamorph repo, `docs-internal/specs/sign-in-name-match/spec.md`. That spec holds the rulings (Q1–Q19), the evidence and the user stories. This spec holds the lookup contract, the unique index and the deploy check.

Follows `docs-internal/specs/username-spaces/` (closed). Reopens its exclusion of sign-in and forgot-password lookup (client Q15), and narrows its exclusion of a unique index on the key.

## Problem Statement

`login` and the name branch of `requestPasswordReset` look the typed name up with `findByUsername`, which compares the stored name byte for byte. Registration trims and collapses the name first, so the two disagree: a different capital, an edge space, a double space or the underscore form returns 401 with a correct password.

`register` runs the synchronous `checkUsername`, then awaits the password hash, then inserts. Other requests pass the check during the hash. The `username` constraint is byte-exact and the `username_key` index is not unique, so twin names sent at the same moment all insert. A rename can land in the same gap.

## Solution

Sign-in and forgot password by name pick the account through the folded key, with the exact stored name taking priority. A unique index on the key, limited to unflagged accounts, makes the database refuse a twin on every route.

## User Stories

1. As the client, I want sign-in to accept a name in any capitals, with edge spaces, with double spaces or in its underscore form, so that released builds work without a change.
2. As the client, I want the exact stored name to sign in as before, so that flagged accounts with odd spacing keep working.
3. As the client, I want one 401 answer for an unknown name, an unclear name and a wrong password, so that the answer never says which it was.
4. As the client, I want forgot password by name to follow the same pick, so that the reset mail goes out for a name in any capitals.
5. As the client, I want a twin registration that loses the race refused with `USERNAME_TAKEN`, so that it reads like any other taken name.
6. As a flagged account, I want a rename onto a held folded name refused with `USERNAME_TAKEN`, so that the route never answers with a server error.
7. As the operator, I want the index step to build on live data without a failed boot, so that the deploy is safe.
8. As the operator, I want the deploy notes to carry the count query, so that I can check the data before the step runs.
9. As staff, I want `findByUsername` unchanged, so that the delete, merge and supporter tools keep the exact match.

## Implementation Decisions

- **Sign-in lookup.** A new `User` lookup for sign-in returns every account whose stored name equals the typed text, or whose `username_key` equals the fold of the collapsed typed text. One query, so the work is the same whoever is asked about. A value that is not a non-empty string returns no rows.
- **The pick (client Q3).** The caller picks in this order: the row whose stored name equals the typed text; else the only row with `username_rename_required = 0`; else the only row; else none. No row means the 401 answer.
- **`login`.** Uses the lookup and the pick. The reserved-account check and the password comparison then run on the picked row, unchanged. A non-string username gets the same 401 and never reaches a bind.
- **`requestPasswordReset`.** The name branch uses the same lookup and pick. Its answer stays the same for a found and an unfound name. The route keeps its trim, so the exact rule applies to the trimmed text (client Q14).
- **Reset budget key (client Q13).** `resetAccountKeyGenerator` collapses the typed name and reads a space as `_`, on top of its lowercase fold, so every spelling that reaches one account shares one budget.
- **`findByUsername`.** Unchanged (client Q9).
- **Unique index (client Q5).** A unique index on `username_key` where `username_rename_required = 0`. The existing plain index on the key stays, because lookups also read flagged rows.
- **Index step on live data (client Q10).** The step counts folded names held by two or more unflagged accounts before it builds the index. When the count is zero, it builds. When it is not, the step flags every member of those groups but the oldest (`created_at`, then `id`), then builds. The step logs how many accounts it flagged.
- **Refusal mapping.** `register` already answers a unique-constraint error that does not name the email column with `USERNAME_TAKEN`; the key index falls into that branch. `renameUsername` gains the same catch around its write. The rename route has no gap of its own in one process, so this catch is a backstop.
- **Registration order.** Unchanged. The index closes the race, so the hash does not move ahead of the check.
- **As built.** The lookup is `findAllForSignIn` and the pick is `signInAccount`, shared by `login` and `requestPasswordReset`. The index step is `usernameTwins`. The placeholder is never flagged and keeps its name (client Q16). Errors other than twin data throw from the step (client Q15). The README's route notes state the new sign-in and reset rule.
- **Reset trim limit (client Q14).** When a tidy account holds the trimmed form of an edge-spaced name, a reset by that name mails the tidy account's own address.
- **Test seeding (client Q17, Q18).** The user test helper takes a `renameRequired` option that sets the flag at insert. Five older tests that seeded two unflagged twins seed the newer twin flagged.

## Testing Decisions

- Tests call the routes and read HTTP replies and stored rows. Prior art: the `usernameKey` and `usernameRename` test files. Two tests go below the routes, because no route can show what they check: one reads the query plan of the sign-in lookup, and one fakes the uniqueness check to reach the rename route's backstop, which one process cannot reach.
- Sign-in table: one account "Jake James" signs in as "Jake James", "jake james", "Jake James " with an edge space, "Jake  James" with a double space, and "Jake_James". A wrong password with each spelling returns 401.
- The existing test that refuses the underscore form at sign-in is rewritten to the new rule.
- Twins: a flagged twin and an unflagged holder. The exact name of each reaches that account. An inexact spelling reaches the unflagged one.
- An all-flagged group of two: each exact name signs in, an inexact spelling returns 401.
- A flagged account stored with a double space signs in by the exact stored name.
- The reserved deleted-user name returns 401 in its stored form and in a folded form.
- A non-string username returns 401.
- Forgot password by name in other capitals issues the reset mail to the account's verified address. Prior art: the reset tests.
- Race: three twin names registered at once give one 201 and two `USERNAME_TAKEN`, with one stored row. A registration in flight against a rename to its twin leaves one unflagged row. Each test fails with the index removed.
- Index step: a fixture database with no unflagged twins builds the index and flags nothing. A fixture with an unflagged twin pair flags the newer account and builds. Flagged twins stay as they were. Prior art: the `usernameRename` step tests.
- `findByUsername` callers: one test per tool path that an inexact name is not found.

## Out of Scope

- A unique index over all accounts.
- Sign-in by email address. Reopened 2026-12-04 at the user's request, after a player reported typing an address at sign-in; built as a quick change, see the README's "Password reset" section.
- Moving the password hash ahead of the uniqueness check.
- Any change to the username rule, the fold or the rename gate setting.

## Further Notes

- **Deploy check.** Run before the deploy and expect `0`. `sqlite3` is not installed on the server, so use the app's driver, opened read-only:

  ```bash
  cd /srv/formamorph/app && node -e "const d=new (require('better-sqlite3'))('/srv/formamorph/data/exotic-dangerous.db',{readonly:true});console.log(d.prepare('SELECT COUNT(*) AS n FROM (SELECT username_key FROM users WHERE username_rename_required = 0 GROUP BY username_key HAVING COUNT(*) > 1)').get())"
  ```

  It returned 0 on 2026-12-03, and the index built on an in-memory copy of the live names. The server notes also say that a rollback does not clear a flag the step set.
- The server ticket deploys on its own. Released clients send the typed name unchanged, so they gain the tolerant match at once.
- With the index in place, any statement that clears the rename flag on a twin is refused. Only `renameFlagged` clears a flag today.
- Production runs one Node process. The index holds for more than one.
- The `init-db` script looks up the admin name byte for byte. If an unflagged account holds another spelling of that name, the script fails on the index. The server boot does not run it.
