# 03: Reserved names

Status: ready-for-agent
Blocked by: None (can start immediately)
Recommended model: Claude Opus 5.5 (`claude-opus-5-5`)
Reasoning effort: high
Model rationale: High by rule: it adds a schema step that changes account rows on boot. A step that flags a staff account or the wrong fold can pass a narrow test.

## What to build

Nobody can register or rename to a staff-like name. An existing non-staff account that holds one is flagged, so the app asks it to rename.

See "Reserved names" in the spec. The rename gate setting stays as it is.

## Acceptance criteria

- [ ] The list is `admin`, `administrator`, `moderator`, `mod`, `staff`, `support`, `formamorph`, `official`, `system`, in the username config.
- [ ] Registration with a listed name answers `400` with `code: "USERNAME_RESERVED"`. So does a rename.
- [ ] The check uses the folded name: `Admin` is refused as `admin` is. A name that only contains a listed word, such as `adminfan`, passes.
- [ ] A schema step sets the required-rename flag on each non-staff account whose folded name is on the list, and logs the count when it flags one.
- [ ] A staff account with a listed name is not flagged.
- [ ] The step runs on every boot. A second boot changes nothing and logs nothing.
- [ ] The step does not change the rename gate setting, and a flagged account's other writes still pass while the gate is off.
- [ ] The boot schema test covers the flag, the staff case, and the second boot.
- [ ] The refusal and the flag rule were each broken once and their tests failed.
- [ ] The glossary defines **Reserved name**. The internal server doc notes that the part 1 deploy needs a database backup because of this step.
