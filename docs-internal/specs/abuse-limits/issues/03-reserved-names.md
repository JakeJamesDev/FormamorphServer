# 03: Reserved names

Status: ready-for-human
Blocked by: None (can start immediately)
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: high
Model rationale: High by rule: it adds a schema step that changes account rows on boot. A step that flags a staff account or the wrong fold can pass a narrow test.

## What to build

Nobody can register or rename to a staff-like name. An existing non-staff account that holds one is flagged, so the app asks it to rename.

See "Reserved names" in the spec. The rename gate setting stays as it is.

## Acceptance criteria

- [x] The list is `admin`, `administrator`, `moderator`, `mod`, `staff`, `support`, `formamorph`, `official`, `system`, in the username config. `RESERVED_USERNAMES` in `src/config/username.js`; `reservedNames.test.js` "refuses %s" registers each one.
- [x] Registration with a listed name answers `400` with `code: "USERNAME_RESERVED"`. So does a rename. `reservedNames.test.js`, registration and rename blocks, full body asserted.
- [x] The check uses the folded name: `Admin` is refused as `admin` is. A name that only contains a listed word, such as `adminfan`, passes. "refuses %s, which folds to a listed name"; "accepts %s, which only contains a listed word" (`adminfan`, `ad min`, `mod-team`, `system_2`).
- [x] A schema step sets the required-rename flag on each non-staff account whose folded name is on the list, and logs the count when it flags one. `reservedNames` step; boot test "flags each non-staff holder of a folded reserved name, and logs the count".
- [x] A staff account with a listed name is not flagged. Boot test "never flags a staff account that holds a listed name" (mod, dev, admin).
- [x] The step runs on every boot. A second boot changes nothing and logs nothing. Boot test "changes and logs nothing on the next boot…"; the demoted-staff test shows it runs again.
- [x] The step does not change the rename gate setting, and a flagged account's other writes still pass while the gate is off. Settings rows equal before and after (boot test); "a holder flagged at boot" publishes a world with `201`.
- [x] The boot schema test covers the flag, the staff case, and the second boot. `bootSchema.test.js` "the reserved-name step" block.
- [x] The refusal and the flag rule were each broken once and their tests failed. Refusal without the fold: 6 red; refusal removed: 16 red. Step without the staff clause: 4 red; on `username` not `username_key`: 3 red; without the flagged guard: second-boot test red.
- [x] The glossary defines **Reserved name**. The internal server doc notes that the part 1 deploy needs a database backup because of this step. `GLOSSARY.md` Moderation table; `docs-internal/server.md` "Reserved names deploy (once)".

## Landed

**Not verified**

- None. Every criterion is ticked.

**For you**

- Before the part 1 deploy, run the read-only count in `docs-internal/server.md` "Reserved names deploy (once)", and look at those accounts if the number surprises you.
- Deploy part 1 with `npm run backup` first. With a count above 0, check the journal for `Schema: reservedNames flagged <n> accounts for rename`.
