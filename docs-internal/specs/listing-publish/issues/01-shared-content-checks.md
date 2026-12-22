# 01: Shared content checks

Status: ready-for-human
Blocked by: None (can start immediately)
Recommended model: Claude Sonnet 5.6 (`claude-sonnet-5-6`)
Reasoning effort: medium
Model rationale: No named risk: the checks and their order don't change, the spec settles the interface, and the publish, update and Mascot suites check the result.

## What to build

Publish, update and the Mascot script use one set of content checks. Authors see the same refusals and the same stored values as today. A later rule then reaches all three from one place.

See "Shared content checks" in the spec, and the parts of "Callers" that name it. The Mascot script's file cleanup moves in ticket 02, so leave it here.

## Acceptance criteria

- [x] One function checks content and gives either a refusal or the derived fields. The publish route, the update route and the Mascot script use it, and no copy of its checks stays in them. (`checkContent` in src/utils/contentChecks.js; spec review found no leftover copy)
- [x] The checks run in today's order: size, models, bundled World, linked images on a Supporter-only World, Avatar file. Refusal bodies and statuses don't change. (`contentChecks.test.js` order rows; spec review compared old and new paths)
- [x] It derives the tags, models, license terms, app version and format. The tags come from the three sources in the spec's order, on both routes. (`the tags of a listing`, 3 cases)
- [x] The routes keep their place for these checks: after the required-field check on a publish, and before the rules for visibility and linked listings on both. (read in the diff and by spec review)
- [x] A publish refuses missing models. An update without models keeps the stored ones, and an update with invalid models is refused. (`promptKind.test.js`, `contentChecks.test.js` model rows)
- [x] An update that sends no content runs no content check. The stored license terms, app version and format stay. (`modelKind`, `promptAppVersion`, `formatGate` suites)
- [x] An update takes the kind and the Supporter-only state from the stored row. A World whose end date has passed counts as public, before the sweep runs too: a test sends it linked images and the update succeeds. (`takes linked images before the sweep clears the flag`; fails without the end-date rule)
- [x] An Avatar's file is parsed once for each request. (by reading: one `Buffer.from` and one `readVrmLicenseMeta` call)
- [x] One table of refused inputs goes to both routes, and both give the same status and body. A row that an existing test covers is not copied. (`publish and update refuse the same input the same way`)
- [x] The Mascot script keeps its error texts and its returned row. Its suite passes with its expected results unchanged. (`publishSupporter.test.js`, unchanged)
- [x] The route that marks a listing Supporter-only keeps its own linked-image check. (read in the diff)

## Landed

**Not verified**

- None.

**For you**

- None. Behavior does not change.
