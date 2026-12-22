import { describe, it, expect, afterEach, vi } from 'vitest';
import { app, request, db, Event, sweepEvents } from './context.js';
import { createUser, authHeader, worldPayload } from './helpers.js';

/**
 * Start, end and cancel each happen whole or not at all. A step is made to fail with a temporary trigger on
 * its write, which is then removed to show that a retry works.
 */

const at = (offsetMinutes) => new Date(Date.now() + offsetMinutes * 60 * 1000).toISOString();

const WINDOWS = {
  scheduled: { startsAt: at(60), endsAt: at(120) },
  active: { startsAt: at(-60), endsAt: at(60) },
  ended: { startsAt: at(-120), endsAt: at(-60) }
};

const makeEvent = (over = {}) => Event.create({
  type: 'contest',
  title: 'Build-off',
  bannerText: 'Build something.',
  body: 'Entries close soon.',
  ...WINDOWS.active,
  ...over
});

const endNow = (event) => db.prepare('UPDATE events SET ends_at = ? WHERE id = ?').run(at(-1), event.id);

const name = (prefix) => `${prefix}-${Math.random().toString(16).slice(2, 8)}`;
const admin = () => createUser({ username: name('admin'), accountType: 'admin' });
const reader = () => createUser({ username: name('reader'), createdAt: '2000-01-01T00:00:00.000Z' });

const subjects = async (user) =>
  (await request(app).get('/api/messages').set(authHeader(user))).body.data.map((message) => message.subject);

const notices = () => db.prepare('SELECT subject, recalled_at FROM messages ORDER BY rowid').all();

const cancel = (event, actor = admin()) =>
  request(app).post(`/api/events/${event.id}/cancel`).set(authHeader(actor)).send({});

const cancelLines = () => db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'event_cancelled'").get().n;

const enter = async (event) => {
  const response = await request(app).post('/api/worlds')
    .set(authHeader(createUser({ username: name('author') })))
    .send(worldPayload({ contestEventId: event.id }));
  expect(response.status).toBe(201);
  return response.body.data.id;
};

const entryOf = (worldId) => db.prepare('SELECT contest_event_id AS id FROM worlds WHERE id = ?').get(worldId).id;

const triggers = [];

/** Make one write abort until `repair` is called. */
const breakWrite = (clause) => {
  const trigger = `break_${triggers.length}`;
  db.exec(`CREATE TRIGGER ${trigger} BEFORE ${clause} BEGIN SELECT RAISE(ABORT, 'refused'); END`);
  triggers.push(trigger);
};

const repair = () => {
  for (const trigger of triggers.splice(0)) db.exec(`DROP TRIGGER ${trigger}`);
};

afterEach(() => {
  repair();
  vi.restoreAllMocks();
  db.exec('DELETE FROM messages; DELETE FROM events; DELETE FROM audit_log');
});

const quietErrors = () => vi.spyOn(console, 'error').mockImplementation(() => {});

describe('a start that fails', () => {
  it.each([
    ['the Notice', 'INSERT ON messages'],
    ['the record of the Notice', 'UPDATE OF start_message_id ON events']
  ])('records nothing when %s fails, and the next sweep posts one', async (step, clause) => {
    quietErrors();
    const event = makeEvent();
    breakWrite(clause);

    expect(await sweepEvents()).toEqual({ started: 0, ended: 0 });
    expect(notices()).toEqual([]);
    expect(Event.findById(event.id).start_message_id).toBeNull();

    repair();
    await sweepEvents();
    await sweepEvents();

    expect(notices()).toHaveLength(1);
    expect(Event.findById(event.id).start_message_id).toBeTruthy();
  });
});

describe('an end that fails', () => {
  it('leaves the pinned Notice up, and the next sweep does both halves once', async () => {
    quietErrors();
    const event = makeEvent();
    await sweepEvents();
    endNow(event);
    breakWrite('INSERT ON messages');

    await sweepEvents();
    expect(notices()).toEqual([{ subject: 'Build-off', recalled_at: null }]);

    repair();
    await sweepEvents();
    await sweepEvents();

    expect(notices()).toEqual([
      { subject: 'Build-off', recalled_at: expect.any(String) },
      { subject: 'Build-off has closed', recalled_at: null }
    ]);
  });
});

describe('a passed window whose start fails', () => {
  it('posts nothing, and the next sweep starts and then ends it', async () => {
    quietErrors();
    const event = makeEvent(WINDOWS.ended);
    breakWrite("INSERT ON messages WHEN NEW.subject = 'Build-off'");

    expect(await sweepEvents()).toEqual({ started: 0, ended: 0 });
    expect(notices()).toEqual([]);

    repair();
    expect(await sweepEvents()).toEqual({ started: 1, ended: 1 });
    await sweepEvents();

    expect(notices()).toEqual([
      { subject: 'Build-off', recalled_at: expect.any(String) },
      { subject: 'Build-off has closed', recalled_at: null }
    ]);
  });
});

describe('a sweep with one failing Event', () => {
  it('logs its ID and still starts the other', async () => {
    const errors = quietErrors();
    // The newer window is swept first, so the failure comes before the good one.
    const broken = makeEvent({ type: 'announcement', title: 'Broken', startsAt: at(-10) });
    const good = makeEvent({ type: 'announcement', title: 'Good' });
    breakWrite("INSERT ON messages WHEN NEW.subject = 'Broken'");

    expect(await sweepEvents()).toEqual({ started: 1, ended: 0 });

    expect(Event.findById(good.id).start_message_id).toBeTruthy();
    expect(errors).toHaveBeenCalledWith(`Failed to start event ${broken.id}:`, expect.any(Error));
  });
});

describe('cancel, by state', () => {
  it.each(Object.keys(WINDOWS))('answers 200 for a Contest that is %s, and releases its Entries', async (window) => {
    const event = makeEvent(WINDOWS.active);
    const worldId = await enter(event);
    db.prepare('UPDATE events SET starts_at = ?, ends_at = ? WHERE id = ?')
      .run(WINDOWS[window].startsAt, WINDOWS[window].endsAt, event.id);
    await sweepEvents();

    const response = await cancel(event);

    expect(response.status).toBe(200);
    expect(response.body.data.state).toBe('cancelled');
    expect(entryOf(worldId)).toBeNull();
    expect(cancelLines()).toBe(1);
  });

  it.each([
    ['a Decided Contest', { type: 'contest' }, true,
      'That contest has already announced its results, so it cannot be canceled'],
    ['an ended announcement', { type: 'announcement' }, false,
      'That announcement has already ended, so it cannot be canceled']
  ])('answers 409 for %s and changes nothing', async (label, over, decided, error) => {
    const staff = admin();
    const event = makeEvent({ ...WINDOWS.active, ...over });
    await sweepEvents();
    const worldId = decided ? await enter(event) : null;
    endNow(event);
    await sweepEvents();
    if (decided) {
      const announced = await request(app).put(`/api/events/${event.id}/results`)
        .set(authHeader(staff)).send({ placements: [{ place: 1, worldId }] });
      expect(announced.status).toBe(200);
    }
    const before = { event: Event.findById(event.id), notices: notices() };

    const response = await cancel(event, staff);

    expect(response.status).toBe(409);
    expect(response.body.error).toBe(error);
    expect({ event: Event.findById(event.id), notices: notices() }).toEqual(before);
    if (worldId) expect(entryOf(worldId)).toBe(event.id);
    expect(cancelLines()).toBe(0);
  });

  it('posts the cancel Notice only for a Contest that closed but was not swept', async () => {
    const event = makeEvent();
    await sweepEvents();
    endNow(event);

    await cancel(event);
    await sweepEvents();

    expect(await subjects(reader())).toEqual(['Build-off has been cancelled']);
  });
});

describe('a cancel that fails', () => {
  it.each([
    ['its Notice', 'INSERT ON messages'],
    ['the release of the Entries', 'UPDATE OF contest_event_id ON worlds']
  ])('changes nothing when %s fails, and the retry does it once', async (step, clause) => {
    const player = reader();
    const event = makeEvent();
    await sweepEvents();
    const worldId = await enter(event);
    breakWrite(clause);

    const failed = await cancel(event);

    expect(failed.status).toBe(500);
    expect(Event.findById(event.id).cancelled_at).toBeNull();
    expect(await subjects(player)).toEqual(['Build-off']);
    expect(entryOf(worldId)).toBe(event.id);
    expect(cancelLines()).toBe(0);

    repair();
    const retried = await cancel(event);

    expect(retried.status).toBe(200);
    expect(await subjects(player)).toEqual(['Build-off has been cancelled']);
    expect(entryOf(worldId)).toBeNull();
    expect(cancelLines()).toBe(1);
  });
});

describe('a second cancel', () => {
  it('answers 200 for an announcement whose window has passed since, and posts and logs nothing', async () => {
    const event = makeEvent({ type: 'announcement' });
    await sweepEvents();
    await cancel(event);
    endNow(event);
    const before = notices();

    const response = await cancel(event);

    expect(response.status).toBe(200);
    expect(notices()).toEqual(before);
    expect(cancelLines()).toBe(1);
  });

  // A Contest decided and canceled before cancel refused Decided ones, with an Entry left behind.
  it('answers 200 for a canceled Contest that is Decided, and releases a left Entry', async () => {
    const event = makeEvent();
    await sweepEvents();
    const worldId = await enter(event);
    Event.cancel(event.id);
    Event.announceResults(event.id);

    const response = await cancel(event);

    expect(response.status).toBe(200);
    expect(cancelLines()).toBe(0);
    expect(entryOf(worldId)).toBeNull();
  });
});
