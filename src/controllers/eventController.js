const Event = require('../models/Event');
const World = require('../models/World');
const User = require('../models/User');
const AuditLog = require('../models/AuditLog');
const { isStaff } = require('../config/roles');
const { isApproved } = require('../config/listingReview');
const { sweepEvents, cancelEvent, announceResults: postResultsBroadcast } = require('../utils/sweepEvents');
const { saveEventPoster, deleteEventPoster } = require('../utils/fileStorage');
const { SUBJECT_MAX, BODY_MAX, byPlace } = require('../utils/eventBroadcasts');

/** Staff-only English: how a place reads in a log line or a refusal. */
const STAFF_PLACE = { 1: 'First place', 2: 'Second place', 3: 'Third place' };

const placeLabel = (place) => STAFF_PLACE[place];

const worldPhrase = ({ world_name: world, author_name: author }) => `${world} by ${author}`;

/** Phrases joined the way a sentence joins them: "A", "A and B", "A, B and C". */
const joinPhrases = (phrases) => (phrases.length < 2
  ? phrases.join('')
  : `${phrases.slice(0, -1).join(', ')} and ${phrases[phrases.length - 1]}`);

/**
 * The public URL of an event's poster artwork, or null when it has none.
 *
 * Keyed on the filename rather than the event, so the URL is immutable — an upload writes a new UUID,
 * which means a replacement can never come back from a cache.
 *
 * @param {string|null|undefined} posterImage - The `poster_image` column
 * @returns {string|null} The URL, or null
 */
const posterUrlFor = (posterImage) => (posterImage ? `/api/event-posters/${posterImage}` : null);

/** The zoom range the client's own controls offer; outside it is a request no organizer's UI produced. */
const MIN_ZOOM = 1;
const MAX_ZOOM = 4;

/** Whether a value is a real number inside a range. */
const numberWithin = (value, low, high) =>
  typeof value === 'number' && Number.isFinite(value) && value >= low && value <= high;

/**
 * How an organizer framed their artwork, or null.
 *
 * `x`/`y` are the fraction of the source that sits at the band's center and `zoom` multiplies the scale
 * that just covers it — one stored value that holds the same subject at every width the band is drawn.
 * Refused rather than repaired, because a placement half inside its ranges is not a framing anyone chose.
 *
 * @param {*} value - Whatever was sent or stored
 * @returns {Object|null} `{ zoom, x, y }`, or null when it is not one
 */
const placementOrNull = (value) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;

  const { zoom, x, y } = value;
  if (!numberWithin(zoom, MIN_ZOOM, MAX_ZOOM)) return null;
  if (!numberWithin(x, 0, 1) || !numberWithin(y, 0, 1)) return null;

  return { zoom, x, y };
};

/**
 * The framing a row holds, read back out of its column.
 *
 * Parsed rather than passed through: the column is text, so a value from a hand-crafted request or an
 * older tool must not reach a client that would then position artwork off the edge of its own band.
 *
 * @param {string|null|undefined} stored - The `poster_placement` column
 * @returns {Object|null} `{ zoom, x, y }`, or null
 */
const placementFor = (stored) => {
  if (!stored) return null;

  try {
    return placementOrNull(JSON.parse(stored));
  } catch {
    return null;
  }
};

/**
 * An event as anyone may see it.
 *
 * The message ids ride along so the client can mark the notice it is showing as read — the banner and
 * the inbox badge would otherwise disagree about whether the reader has seen the same announcement.
 *
 * @param {Object} row - An event row with its derived `state`
 * @returns {Object} The public DTO
 */
const placementDto = (row) => ({
  place: row.place,
  worldId: row.world_id || null,
  worldName: row.world_name,
  authorName: row.author_name
});

const toDto = (row, placements = Event.placements(row.id)) => ({
  id: row.id,
  type: row.type,
  state: row.state,
  title: row.title,
  bannerText: row.banner_text,
  body: row.body,
  rulesText: row.rules_text || null,
  posterColor: row.poster_color || null,
  posterImageUrl: posterUrlFor(row.poster_image),
  // Served on the slim rows too: three numbers is nothing next to the prose those rows leave out, and a
  // list that showed artwork framed differently from the poster would be the same event seen twice.
  posterPlacement: placementFor(row.poster_placement),
  startsAt: row.starts_at,
  endsAt: row.ends_at,
  cancelledAt: row.cancelled_at || null,
  startMessageId: row.start_message_id || null,
  endMessageId: row.end_message_id || null,
  resultsMessageId: row.results_message_id || null,
  resultsAnnouncedAt: row.results_announced_at || null,
  placements: placements.map(placementDto),
  createdAt: row.created_at,
  updatedAt: row.updated_at
});

/**
 * A whole list of events as DTOs, with every podium read in one query.
 *
 * The archive is one row per contest ever run, so letting each DTO fetch its own placements would put a
 * query per row behind the list surface every client opens.
 *
 * @param {Array<Object>} rows - Event rows with their derived state
 * @returns {Array<Object>} The public DTOs
 */
const toDtoList = (rows) => {
  const byEvent = new Map();
  for (const placement of Event.placementsFor(rows.map((row) => row.id))) {
    const held = byEvent.get(placement.event_id);
    if (held) held.push(placement);
    else byEvent.set(placement.event_id, [placement]);
  }

  return rows.map((row) => toDto(row, byEvent.get(row.id) ?? []));
};

/**
 * @desc    Events running right now
 * @route   GET /api/events/active
 * @access  Public
 */
exports.getActiveEvents = async (req, res, next) => {
  try {
    // Anything whose window opened or closed while the timer was between ticks moves first, so this
    // route can never answer with a banner that should be up or one that should be gone.
    await sweepEvents();

    const events = toDtoList(Event.getActive());

    res.status(200).json({ success: true, count: events.length, data: events });
  } catch (error) {
    next(error);
  }
};

/**
 * The prose an event carries: the poster's body and, for a contest, its rules. Together they are most of
 * a row's bytes, and the archive keeps every event that ever started.
 */
const PROSE_FIELDS = ['body', 'rulesText'];

/**
 * The same DTO with its prose left out.
 *
 * The keys are removed rather than nulled. A caller tells a trimmed row from a whole one by asking
 * whether the field is there at all, and `rulesText: null` is what an announcement legitimately carries.
 *
 * @param {Object} dto - A public DTO
 * @returns {Object} A copy without the prose fields
 */
const withoutProse = (dto) => {
  const out = { ...dto };
  PROSE_FIELDS.forEach((field) => { delete out[field]; });
  return out;
};

/**
 * Whether a query asked for the trimmed rows. Opt-in: an older client sends nothing and is served whole
 * rows, which is why deploying this breaks none of them.
 *
 * @param {*} value - The `slim` query value; a bare `?slim` arrives as an empty string
 * @returns {boolean} Whether to trim
 */
const wantsSlim = (value) => value === '' || value === '1' || value === 'true';

/**
 * @desc    Every event that has started, including those that have ended — the archive source
 * @route   GET /api/events
 * @access  Public (staff additionally see scheduled and cancelled events)
 */
exports.getEvents = async (req, res, next) => {
  try {
    await sweepEvents();

    const slim = wantsSlim(req.query.slim);
    const dtos = toDtoList(Event.getList({ includeUnannounced: isStaff(req.user) }));
    const events = slim ? dtos.map(withoutProse) : dtos;

    res.status(200).json({ success: true, count: events.length, data: events });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    One event in full — what a trimmed list is read out to when its prose is needed
 * @route   GET /api/events/:id
 * @access  Public (staff additionally see scheduled and cancelled events)
 */
exports.getEvent = async (req, res, next) => {
  try {
    await sweepEvents();

    const event = Event.findById(req.params.id);
    // The list's visibility rule, applied one row at a time: a detail read must not be the way around it.
    const visible = event && (isStaff(req.user) || (!event.cancelled_at && hasStarted(event)));
    if (!visible) return res.status(404).json({ success: false, error: 'Event not found' });

    res.status(200).json({ success: true, data: toDto(event) });
  } catch (error) {
    next(error);
  }
};

/**
 * Caps on the authored fields. The title and the body become a broadcast's subject and body, so they
 * borrow the composer's limits; a banner line is one row of a card and is held far shorter than either.
 */
const TITLE_MAX = SUBJECT_MAX;
const BANNER_MAX = 280;

/** Whether an event's window has opened, cancelled rows included — a cancelled event still started. */
const hasStarted = (row, now = new Date()) => new Date(row.starts_at) <= now;

/**
 * Read a timestamp the way the table stores them.
 *
 * Everything written here is normalized to ISO, because every comparison in the model goes through
 * `datetime()` and a value in some other format would compare against the rest of the table by luck.
 *
 * @param {*} value - Whatever the caller sent
 * @returns {string|null} The instant as ISO, or null when it is not one
 */
const isoOrNull = (value) => {
  if (typeof value !== 'string' && typeof value !== 'number') return null;

  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
};

const trimmed = (value) => (typeof value === 'string' ? value.trim() : '');

/**
 * Read an organizer's poster color.
 *
 * Hex only, which is what the client's picker emits and what CSS can paint. A value in some other
 * notation is refused rather than stored, because the client would then fall back to the default band
 * and the admin would have no way to tell their color from a color that simply did not apply.
 *
 * Shorthand is expanded rather than refused, matching the client's own parser: `#0af` is a color a
 * person can reasonably have typed or pasted off a stylesheet. Storing the expanded form means every
 * reader — including a client older than this server — sees the one canonical spelling.
 *
 * @param {*} value - Whatever the caller sent
 * @returns {string|null} The color as lowercase `#rrggbb`, or null when it is not one
 */
const hexOrNull = (value) => {
  const raw = trimmed(value).toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(raw)) return raw;

  if (/^#[0-9a-f]{3}$/.test(raw)) {
    return `#${raw.slice(1).split('').map((digit) => digit + digit).join('')}`;
  }

  return null;
};

/**
 * Validate and normalize an event payload.
 *
 * On an edit only the keys actually sent are read, so an admin fixing a typo in the banner cannot blank
 * the body by not mentioning it — and `rulesText: ''` still means "clear the rules", which is why the
 * absent case and the empty case are told apart here rather than in the model.
 *
 * @param {Object} body - Request body
 * @param {Object} [options] - `{ partial }` — true for an edit, where every field is optional
 * @returns {Object} `{ error }` on rejection, otherwise the normalized fields
 */
const parseEventBody = (body, { partial = false } = {}) => {
  const fields = {};
  const has = (key) => body[key] !== undefined;

  if (!partial || has('type')) {
    const type = body.type || 'announcement';
    if (!Event.TYPES.includes(type)) return { error: 'Invalid event type' };
    fields.type = type;
  }

  for (const [key, max, label] of [
    ['title', TITLE_MAX, 'Title'],
    ['bannerText', BANNER_MAX, 'Banner text'],
    ['body', BODY_MAX, 'Body']
  ]) {
    if (partial && !has(key)) continue;

    const value = trimmed(body[key]);
    if (!value) return { error: `${label} is required` };
    if (value.length > max) return { error: `${label} must be ${max} characters or fewer` };
    fields[key] = value;
  }

  if (has('rulesText')) {
    const rules = trimmed(body.rulesText);
    if (rules.length > BODY_MAX) return { error: `Rules must be ${BODY_MAX} characters or fewer` };
    fields.rulesText = rules || null;
  } else if (!partial) {
    fields.rulesText = null;
  }

  // Absent leaves the stored color alone on an edit and means "no color" on a create; empty clears it.
  if (has('posterColor')) {
    const raw = trimmed(body.posterColor);
    const color = raw ? hexOrNull(raw) : null;
    if (raw && !color) return { error: 'Poster color must be a hex color like #1e3a8a' };
    fields.posterColor = color;
  } else if (!partial) {
    fields.posterColor = null;
  }

  // Sent independently of the artwork, so nudging a stored image's framing needs no re-upload. Absent
  // leaves the stored framing alone on an edit; an explicit null restores the centered cover.
  if (has('posterPlacement')) {
    if (body.posterPlacement === null) {
      fields.posterPlacement = null;
    } else {
      const placement = placementOrNull(body.posterPlacement);
      if (!placement) {
        return { error: `Poster placement must be { zoom, x, y } with zoom ${MIN_ZOOM}-${MAX_ZOOM} and x/y 0-1` };
      }
      fields.posterPlacement = JSON.stringify(placement);
    }
  } else if (!partial) {
    fields.posterPlacement = null;
  }

  for (const [key, label] of [['startsAt', 'Start'], ['endsAt', 'End']]) {
    if (partial && !has(key)) continue;

    const value = isoOrNull(body[key]);
    if (!value) return { error: `${label} must be a valid timestamp` };
    fields[key] = value;
  }

  return fields;
};

/**
 * The window an event would have once a patch is applied, for the checks that are about the whole
 * window rather than the field that changed.
 *
 * @param {Object} row - The existing event row
 * @param {Object} fields - The normalized patch
 * @returns {Object} `{ startsAt, endsAt }`
 */
const resultingWindow = (row, fields) => ({
  startsAt: fields.startsAt || row.starts_at,
  endsAt: fields.endsAt || row.ends_at
});

/**
 * Refuse a window that is not one, or one already spoken for.
 *
 * The overlap rule is checked on the resulting window rather than on what was sent, so extending a
 * contest into next month's is caught even though `starts_at` never moved.
 *
 * @param {Object} window - `{ startsAt, endsAt }`
 * @param {string} type - The event type the window belongs to
 * @param {string|null} [excludeId] - The event being edited
 * @returns {Object|null} `{ status, error }` on refusal, otherwise null
 */
const windowConflict = ({ startsAt, endsAt }, type, excludeId = null) => {
  if (new Date(endsAt) <= new Date(startsAt)) {
    return { status: 400, error: 'End must be after start' };
  }

  if (type !== 'contest') return null;

  const clash = Event.conflictingContest({ startsAt, endsAt, excludeId });
  if (!clash) return null;

  return { status: 409, error: `That window overlaps the contest "${clash.title}"` };
};

/**
 * Note an event in the audit trail. The title is the snapshot, since an event may be deleted outright.
 *
 * @param {string} action - One of the event actions
 * @param {Object} actor - The acting user
 * @param {Object} row - The event row
 */
const auditEvent = (action, actor, row) => {
  AuditLog.tryRecord({ action, actor, targetKind: 'event', targetName: row.title, snippet: row.id });
};

/**
 * @desc    Schedule an event
 * @route   POST /api/events
 * @access  Admin
 */
exports.createEvent = async (req, res, next) => {
  try {
    const fields = parseEventBody(req.body);
    if (fields.error) return res.status(400).json({ success: false, error: fields.error });

    const conflict = windowConflict(fields, fields.type);
    if (conflict) return res.status(conflict.status).json({ success: false, error: conflict.error });

    // Written after the refusals, so a window that was never going to be accepted leaves no file behind.
    const posterImage = req.body.posterImage ? await saveEventPoster(req.body.posterImage) : null;

    // A framing with nothing to frame would misplace whatever artwork is uploaded next.
    const posterPlacement = posterImage ? fields.posterPlacement : null;

    const event = Event.create({ ...fields, posterImage, posterPlacement, createdBy: req.user.id });

    auditEvent('event_created', req.user, event);

    // A window that has already opened is swept here rather than at the next tick: an admin scheduling
    // something for right now expects the notice to go out, not to appear within the hour.
    await sweepEvents();

    res.status(201).json({ success: true, data: toDto(Event.findById(event.id)) });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Edit an event
 * @route   PUT /api/events/:id
 * @access  Admin
 */
exports.updateEvent = async (req, res, next) => {
  try {
    const existing = Event.findById(req.params.id);
    if (!existing) return res.status(404).json({ success: false, error: 'Event not found' });

    const fields = parseEventBody(req.body, { partial: true });
    if (fields.error) return res.status(400).json({ success: false, error: fields.error });

    // The type decides which rules apply and what a client unlocks, and both are already out in a
    // broadcast by the time anyone could want it changed. A new event is the answer.
    if (fields.type && fields.type !== existing.type) {
      return res.status(400).json({ success: false, error: 'An event type cannot be changed' });
    }

    // People have been told when this begins, and for a contest the entry window opening is the thing
    // itself. Moving the end is the live edit that matters; moving the start is a different event.
    if (fields.startsAt && fields.startsAt !== existing.starts_at && hasStarted(existing)) {
      return res.status(400).json({ success: false, error: 'A started event cannot have its start moved' });
    }

    const conflict = windowConflict(resultingWindow(existing, fields), existing.type, existing.id);
    if (conflict) return res.status(conflict.status).json({ success: false, error: conflict.error });

    // Absent leaves the stored artwork alone — an edit that never opened the picker must not delete the
    // file — while an explicit null clears it and a data URI replaces it.
    if (req.body.posterImage !== undefined) {
      fields.posterImage = req.body.posterImage ? await saveEventPoster(req.body.posterImage) : null;

      // Any write to the artwork resets its framing unless the same request names one, because a
      // transform chosen for one picture crops a different one somewhere nobody meant. Clearing the
      // artwork clears the framing outright — there is nothing left for it to be about.
      if (!fields.posterImage || fields.posterPlacement === undefined) fields.posterPlacement = null;
    }

    // Nothing here posts, recalls or re-sends: an edit changes what the event says it is, and the
    // notices already sent are ordinary messages the admin polishes through the message edit route.
    const event = Event.update(existing.id, fields);

    // Only once the row no longer points at it: a delete before the write would strand the event on a
    // missing file if the update threw.
    if (fields.posterImage !== undefined && existing.poster_image && existing.poster_image !== fields.posterImage) {
      await deleteEventPoster(existing.poster_image);
    }

    auditEvent('event_edited', req.user, event);

    res.status(200).json({ success: true, data: toDto(event) });
  } catch (error) {
    next(error);
  }
};

/**
 * Call an event off — the answer for anything that has already been announced.
 *
 * Idempotent, because the transition is: a second cancel keeps the first stamp and posts nothing more.
 * Entries are released here rather than left pointing at a dead event, so nothing downstream ever has
 * to ask whether the contest a world is entered in is still happening.
 *
 * @desc    Cancel an event
 * @route   POST /api/events/:id/cancel
 * @access  Admin
 */
exports.cancelEventById = async (req, res, next) => {
  try {
    const existing = Event.findById(req.params.id);
    if (!existing) return res.status(404).json({ success: false, error: 'Event not found' });

    const alreadyCancelled = Boolean(existing.cancelled_at);
    const cancelled = cancelEvent(existing);

    Event.clearEntries(existing.id);

    if (!alreadyCancelled) auditEvent('event_cancelled', req.user, cancelled || existing);

    res.status(200).json({ success: true, data: toDto(cancelled || Event.findById(existing.id)) });
  } catch (error) {
    next(error);
  }
};

/** The places a podium can hold, in the order they read. Any number of worlds may share one. */
const PLACES = [1, 2, 3];

/**
 * Whether a podium's places run from first place with no gaps.
 *
 * Sorted, the first place is 1, and every later place either repeats the one before it or is one more. A
 * tie removes no place: 1, 1, 2 holds, and 1, 1, 3 does not. How many worlds win is the judge's call, and
 * the shape check caps a place at 3.
 *
 * @param {number[]} sorted - The places, ascending
 * @returns {boolean} True when the places have no gap
 */
const hasNoGaps = (sorted) => sorted[0] === 1 && sorted.every(
  (place, index) => index === 0 || place === sorted[index - 1] || place === sorted[index - 1] + 1
);

/**
 * Two strings in code-unit order, the collation SQLite gives the columns these values come out of.
 *
 * `localeCompare` would be wrong here: it weighs punctuation by locale, so a timestamp written as
 * `2025-01-01 00:00:00` and one written as `2025-01-01T00:00:00.000Z` need not order the same way the
 * database orders them.
 *
 * @param {string} first - The left value
 * @param {string} second - The right value
 * @returns {number} Negative, zero or positive, as a sort comparator wants
 */
const compareText = (first, second) => {
  if (first === second) return 0;
  return first < second ? -1 : 1;
};

/**
 * Read a podium out of a request body, or say why it is not one.
 *
 * The no-gap rule lives here rather than in the two routes that need it, so announcing and editing cannot
 * drift into judging the same request differently. Two kinds of wrong, and the status says which: a body
 * that is not a podium at all reads 400, and an entry that cannot hold the place it was given reads 409 —
 * the same split the rest of this controller uses.
 *
 * Every entry is checked against the three refusals the single winner was: the listing has to still be an
 * entry in this contest, it has to be one people can actually see, and it must not belong to whoever is
 * judging. Staff enter contests like anyone else in a community this size, so refusing to let them crown
 * themselves is the one rule that keeps that above board. A world that shares a place meets all three.
 *
 * The stored order is the server's, not the sender's: place first, and inside a place the listing that was
 * published earliest. Staff judge ties by hand and their list order says nothing about which came first.
 *
 * @param {Object} event - The contest being judged
 * @param {*} body - The request body
 * @param {Object} actor - The judging account
 * @returns {Object} `{ placements }` when it holds, or `{ refusal: { status, error } }`
 */
const readPodium = (event, body, actor) => {
  const sent = body && body.placements;
  const refuse = (status, error) => ({ refusal: { status, error } });

  if (!Array.isArray(sent)) return refuse(400, 'A list of placements is required');
  if (sent.length === 0) return refuse(400, 'First place is required');

  const shaped = sent.every((entry) => entry
    && PLACES.includes(entry.place)
    && typeof entry.worldId === 'string'
    && entry.worldId);
  if (!shaped) return refuse(400, 'Each placement needs a place of 1, 2 or 3 and a world ID');

  const worldIds = sent.map((entry) => entry.worldId);
  if (new Set(worldIds).size !== worldIds.length) return refuse(400, 'One place per world');

  // Compared numerically rather than by `sort()`'s default, which orders as text — right for one digit
  // and quietly wrong the day a podium grows past nine places.
  const places = sent.map((entry) => entry.place).sort((a, b) => a - b);
  if (!hasNoGaps(places)) {
    return refuse(400, 'A podium runs from first place down with no gap between places');
  }

  const entries = [];

  for (const { place, worldId } of sent) {
    const world = World.findById(worldId);

    if (!world) return refuse(404, 'World not found');
    if (world.contest_event_id !== event.id) {
      return refuse(409, 'That listing is not an entry in this contest');
    }
    if (world.quarantined_at) {
      return refuse(409, 'A quarantined entry cannot place. Release it first.');
    }
    if (!isApproved(world)) {
      return refuse(409, 'An entry waiting for review cannot place. Approve it first.');
    }
    if (world.author_id === actor.id) {
      return refuse(409, 'You cannot place your own entry');
    }

    const author = User.findById(world.author_id);
    entries.push({
      place,
      worldId: world.id,
      name: world.name,
      authorName: author ? author.username : 'a departed account',
      publishedAt: world.created_at || ''
    });
  }

  // The listing id breaks a dead heat, so two listings published in the same millisecond still come out in
  // the same order every time rather than in whatever order the request happened to carry them.
  // `publishedAt` is scratch for this sort alone; the pass below builds the rows without it.
  entries.sort((first, second) => first.place - second.place
    || compareText(first.publishedAt, second.publishedAt)
    || compareText(first.worldId, second.worldId));

  const placements = [];
  for (const entry of entries) {
    const above = placements[placements.length - 1];
    placements.push({
      place: entry.place,
      position: above && above.place === entry.place ? above.position + 1 : 0,
      worldId: entry.worldId,
      name: entry.name,
      authorName: entry.authorName
    });
  }

  return { placements };
};

/**
 * The podium as one line, for a log entry and nothing else.
 *
 * Grouped by place as the broadcast is, so the log and the announcement show a tie on one line.
 *
 * @param {Array<Object>} placements - The stored placement rows, ordered by place then position
 * @returns {string} One line naming every place held
 */
const podiumSnippet = (placements) => byPlace(placements)
  .map(({ place, rows }) => `${placeLabel(place)}: ${joinPhrases(rows.map(worldPhrase))}`)
  .join('; ');

/**
 * Which worlds an edit moved, and where each one came from.
 *
 * Keyed by world rather than by place, because a place holds any number of worlds: a per-place diff
 * would name one holder of a shared place and drop the other silently. A world whose place is unchanged
 * leaves no line even when its position inside that place moved — that order is the server's, read off
 * publish time, so no one decided it and no one is accountable for it.
 *
 * A row with no world id matches nothing, so it reads as removed — which is what a replace does to it.
 *
 * @param {Array<Object>} before - The stored rows before the edit
 * @param {Array<Object>} after - The stored rows after it
 * @returns {Array<Object>} `[{ row, was, now }]`, the worlds still placed first
 */
const placeChanges = (before, after) => {
  const wasAt = new Map(before.filter((row) => row.world_id).map((row) => [row.world_id, row.place]));
  const stillPlaced = new Set(after.map((row) => row.world_id));
  const changes = [];

  for (const row of after) {
    const was = wasAt.has(row.world_id) ? wasAt.get(row.world_id) : null;
    if (was !== row.place) changes.push({ row, was, now: row.place });
  }

  for (const row of before) {
    if (row.world_id && stillPlaced.has(row.world_id)) continue;
    changes.push({ row, was: row.place, now: null });
  }

  return changes;
};

/**
 * Why a stored podium cannot be replaced, or null when it can.
 *
 * A listing that is taken down leaves its placement row behind with a null world reference, so the archive
 * still says who placed where. Nothing can put that row back: an edit replaces the podium wholesale from
 * the request, and a world with no listing has no id for a request to carry. So the first correction after
 * a takedown would quietly erase a result the archive was built to keep.
 *
 * Refusing is the honest answer, because no request means "leave that row alone". The message names the
 * places that are in the way, so a caller knows which ones rather than guessing why an edit it can see
 * nothing wrong with will not take.
 *
 * @param {Array<Object>} stored - The placement rows as they stand
 * @returns {string|null} The refusal, or null when every placed listing is still there
 */
const lostListingRefusal = (stored) => {
  const lost = stored.filter((row) => !row.world_id);
  if (lost.length === 0) return null;

  const named = joinPhrases(lost.map((row) => `${placeLabel(row.place)} (${row.world_name})`));

  return lost.length === 1
    ? `${named} is no longer a listing. Editing would erase that placement.`
    : `${named} are no longer listings. Editing would erase those placements.`;
};

/** How one moved world reads in the log: where it stands now, and where it stood before. */
const changeSnippet = ({ row, was, now }) => (now === null
  ? `Removed: ${worldPhrase(row)} (was ${placeLabel(was)})`
  : `${placeLabel(now)}: ${worldPhrase(row)}${was ? ` (was ${placeLabel(was)})` : ''}`);

/**
 * Announce a contest's podium, and tell everyone.
 *
 * The decision moment: one request carries the whole podium, so players never meet a contest that has
 * announced gold and is still thinking about silver. It is also what lifts the entry lock and what makes
 * the contest read as decided — none of which any single place does on its own.
 *
 * Once. A second announce would be a second set of results for the same contest, so it is refused rather
 * than quietly overwritten; correcting a podium afterwards is the edit route, which announces nothing.
 *
 * @desc    Announce a contest's results
 * @route   PUT /api/events/:id/results
 * @access  Admin
 */
exports.announceResults = async (req, res, next) => {
  try {
    const event = Event.findById(req.params.id);
    if (!event) return res.status(404).json({ success: false, error: 'Event not found' });

    if (event.type !== 'contest') {
      return res.status(400).json({ success: false, error: 'Only a contest has results' });
    }

    if (event.results_announced_at) {
      return res.status(409).json({ success: false, error: 'That contest has already announced its results' });
    }

    const { placements: podium, refusal } = readPodium(event, req.body, req.user);
    if (refusal) return res.status(refusal.status).json({ success: false, error: refusal.error });

    // Stored before the notice is written, because the notice is written from the store — which is what
    // makes the announcement and the archive say the same thing forever.
    const placements = Event.setPlacements(event.id, podium);
    const stamped = Event.announceResults(event.id);
    const announced = postResultsBroadcast(stamped, placements);

    const gold = World.findById(podium[0].worldId);

    AuditLog.tryRecord({
      action: 'results_announced',
      actor: req.user,
      targetUser: gold ? User.findById(gold.author_id) : null,
      targetKind: 'event',
      targetName: event.title,
      snippet: podiumSnippet(placements)
    });

    res.status(200).json({ success: true, data: toDto(announced || stamped, placements) });
  } catch (error) {
    next(error);
  }
};

/**
 * Correct an announced podium.
 *
 * Silent by design: a place fixed a day later is a correction rather than news, and re-broadcasting would
 * spend every player's attention on the server's own mistake. What it leaves instead is a log line per
 * place that actually moved, so a correction is accountable without being announced.
 *
 * Only after an announcement. Before one there is nothing stored to correct — the podium is still being
 * assembled in the dialog, which keeps its own staging and sends it whole.
 *
 * @desc    Edit an announced podium
 * @route   PUT /api/events/:id/placements
 * @access  Admin
 */
exports.editPlacements = async (req, res, next) => {
  try {
    const event = Event.findById(req.params.id);
    if (!event) return res.status(404).json({ success: false, error: 'Event not found' });

    if (event.type !== 'contest') {
      return res.status(400).json({ success: false, error: 'Only a contest has results' });
    }

    if (!event.results_announced_at) {
      return res.status(409).json({ success: false, error: 'Announce the results before editing the podium' });
    }

    // Read first and judged before the body, because no body can answer it: this is the podium's own
    // state refusing, the way an unannounced contest does, rather than anything the request got wrong.
    const before = Event.placements(event.id);
    const lost = lostListingRefusal(before);
    if (lost) return res.status(409).json({ success: false, error: lost });

    const { placements: podium, refusal } = readPodium(event, req.body, req.user);
    if (refusal) return res.status(refusal.status).json({ success: false, error: refusal.error });

    const placements = Event.setPlacements(event.id, podium);

    for (const change of placeChanges(before, placements)) {
      const moved = change.row.world_id ? World.findById(change.row.world_id) : null;

      AuditLog.tryRecord({
        action: 'podium_edited',
        actor: req.user,
        targetUser: moved ? User.findById(moved.author_id) : null,
        targetKind: 'event',
        targetName: event.title,
        snippet: changeSnippet(change)
      });
    }

    res.status(200).json({ success: true, data: toDto(Event.findById(event.id), placements) });
  } catch (error) {
    next(error);
  }
};

/**
 * Remove an event that never happened.
 *
 * Only before it starts. Once a notice has gone out there is something to explain, and the honest
 * record of that is a cancellation — deleting the row would leave a recalled broadcast about an event
 * nobody can look up.
 *
 * @desc    Delete an event
 * @route   DELETE /api/events/:id
 * @access  Admin
 */
exports.deleteEvent = async (req, res, next) => {
  try {
    const existing = Event.findById(req.params.id);
    if (!existing) return res.status(404).json({ success: false, error: 'Event not found' });

    if (hasStarted(existing)) {
      return res.status(409).json({ success: false, error: 'A started event can only be cancelled' });
    }

    Event.clearEntries(existing.id);
    Event.delete(existing.id);
    // The row is gone, so nothing can still be serving this file.
    await deleteEventPoster(existing.poster_image);

    auditEvent('event_deleted', req.user, existing);

    res.status(200).json({ success: true, data: {} });
  } catch (error) {
    next(error);
  }
};
