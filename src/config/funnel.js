/**
 * The steps of the Formamorph AI offer that the client counts, and the budget for counting them.
 *
 * A step is a name on the wire, never a free string, so a typo or a probe cannot add a row. The limiter
 * keeps its counts in memory and keys on the address; the address is never written to the database.
 *
 * Its own module so the route and the tests name one list and one number.
 */

const { MINUTE_MS } = require('./time');

// A step is `<source>_<step>`. Only some pairs exist: the notice and locked sources have no shown step.
const SOURCE_STEPS = {
  setup: ['offer_shown', 'see_levels', 'patreon_click', 'checklist_finished'],
  demo: ['offer_shown', 'see_levels', 'patreon_click', 'checklist_finished'],
  engine: ['offer_shown', 'see_levels', 'patreon_click', 'checklist_finished'],
  notice: ['see_levels', 'patreon_click', 'checklist_finished'],
  locked: ['see_levels', 'patreon_click', 'checklist_finished']
};

// Names that v3.6.2 clients send, with no source.
const LEGACY_FUNNEL_STEPS = ['offer_shown', 'see_levels', 'patreon_click', 'checklist_finished'];

/** Each step name with its source and step apart. A legacy name has no source. */
const FUNNEL_STEP_PARTS = [
  ...LEGACY_FUNNEL_STEPS.map((step) => ({ name: step, source: null, step })),
  ...Object.entries(SOURCE_STEPS)
    .flatMap(([source, steps]) => steps.map((step) => ({ name: `${source}_${step}`, source, step })))
];

const FUNNEL_STEPS = FUNNEL_STEP_PARTS.map(({ name }) => name);

const FUNNEL_WINDOW_MS = MINUTE_MS;
const FUNNEL_LIMIT = 30;

module.exports = { FUNNEL_STEPS, FUNNEL_STEP_PARTS, LEGACY_FUNNEL_STEPS, SOURCE_STEPS, FUNNEL_WINDOW_MS, FUNNEL_LIMIT };
