import { describe, it, expect, afterEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { app, request, db, paths, Event, sweepEvents } from './context.js';
import { createUser, authHeader, worldPayload, TINY_PNG } from './helpers.js';

/**
 * What an edit may change in each state of an Event, and what is left when the Event changes, or the write
 * fails, while a Poster is being saved. A test holds the real file write to act in that gap.
 */

const MINUTE = 60 * 1000;
const at = (offsetMinutes) => new Date(Date.now() + offsetMinutes * MINUTE).toISOString();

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

const name = (prefix) => `${prefix}-${Math.random().toString(16).slice(2, 8)}`;
const admin = () => createUser({ username: name('admin'), accountType: 'admin' });

const edit = (event, body, actor = admin()) =>
  request(app).put(`/api/events/${event.id}`).set(authHeader(actor)).send(body);
const cancel = (event) => request(app).post(`/api/events/${event.id}/cancel`).set(authHeader(admin())).send({});

const enter = (event, author = createUser({ username: name('author') })) =>
  request(app).post('/api/worlds').set(authHeader(author)).send(worldPayload({ contestEventId: event.id }));

const subjects = () => db.prepare('SELECT subject FROM messages ORDER BY rowid').all().map((row) => row.subject);
const editLines = () => db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'event_edited'").get().n;
const posters = () => fs.readdirSync(paths.EVENT_POSTERS_DIR).sort();

/** Everything an edit can change. */
const stored = (event) => ({ row: Event.findById(event.id), posters: posters(), lines: editLines(), notices: subjects() });

/** A running Event with a Poster on disk. */
const withPoster = async () => {
  const event = makeEvent({ type: 'announcement' });
  expect((await edit(event, { posterImage: TINY_PNG })).status).toBe(200);
  return Event.findById(event.id);
};

const { writeFile } = fs.promises;

/** Hold the Poster writes until `count` have started, run `action`, then let them finish. */
const holdPosterWrites = (count, action = () => {}) => {
  let started = 0;
  let release;
  const released = new Promise((resolve) => { release = resolve; });
  vi.spyOn(fs.promises, 'writeFile').mockImplementation(async (file, ...rest) => {
    if (path.dirname(String(file)) === paths.EVENT_POSTERS_DIR) {
      started += 1;
      if (started === count) {
        await action();
        release();
      }
      await released;
    }
    return writeFile(file, ...rest);
  });
};

afterEach(() => {
  vi.restoreAllMocks();
  db.exec('DROP TRIGGER IF EXISTS fail_edit; DELETE FROM messages; DELETE FROM events; DELETE FROM audit_log');
});

describe('an edit of a canceled Event', () => {
  it.each([
    ['a text edit', { title: 'Renamed' }],
    ['a Poster edit', { posterImage: TINY_PNG }],
    ['a moved end', { endsAt: at(240) }],
    ['a type it can never have', { type: 'announcement' }]
  ])('answers 409 to %s and changes nothing', async (_label, body) => {
    const event = makeEvent();
    Event.cancel(event.id);
    const before = stored(event);

    const response = await edit(event, body);

    expect(response.status).toBe(409);
    expect(response.body.error).toBe('A canceled event cannot be changed');
    expect(stored(event)).toEqual(before);
  });

  it('never writes the Poster it was sent', async () => {
    const event = makeEvent();
    Event.cancel(event.id);
    const write = vi.spyOn(fs.promises, 'writeFile');

    await edit(event, { posterImage: TINY_PNG });

    expect(write).not.toHaveBeenCalled();
  });

  it('answers 400 to an invalid body', async () => {
    const event = makeEvent();
    Event.cancel(event.id);

    const response = await edit(event, { title: '' });

    expect(response.status).toBe(400);
    expect(response.body.error).toBe('Title is required');
  });
});

describe('an end that has passed', () => {
  it.each([
    ['a Contest in Judging', {}, false],
    ['a Decided Contest', {}, true],
    ['an ended announcement', { type: 'announcement' }, false]
  ])('stays fixed for %s, and a text and Poster edit still lands', async (_label, over, decided) => {
    const event = makeEvent({ ...WINDOWS.ended, ...over });
    if (decided) Event.announceResults(event.id);
    const before = stored(event);

    const moved = await edit(event, { endsAt: at(60) });

    expect(moved.status).toBe(400);
    expect(moved.body.error).toBe('An ended event cannot have its end moved');
    expect(stored(event)).toEqual(before);
    expect((await edit(event, { title: 'Renamed', posterImage: TINY_PNG })).body.data)
      .toMatchObject({ title: 'Renamed', posterImageUrl: expect.any(String), endsAt: event.ends_at });
  });

  it('keeps the Entries of a Contest in Judging locked after the refusal', async () => {
    const event = makeEvent();
    const author = createUser({ username: name('author') });
    const worldId = (await enter(event, author)).body.data.id;
    db.prepare('UPDATE events SET ends_at = ? WHERE id = ?').run(at(-1), event.id);

    await edit(event, { endsAt: at(60) });

    const rewrite = await request(app).put(`/api/worlds/${worldId}`).set(authHeader(author)).send({ name: 'Rewritten' });
    expect(rewrite.status).toBe(409);
  });
});

describe('an end in the same minute as the stored one', () => {
  /** An end 30.5 seconds into a minute, and that minute as the form's field sends it. */
  const endAround = (offsetMinutes) => {
    const minute = Math.floor(Date.now() / MINUTE) * MINUTE + offsetMinutes * MINUTE;
    return { end: new Date(minute + 30500).toISOString(), sent: new Date(minute).toISOString() };
  };

  it.each([
    ['in Judging', -10],
    ['that is running', 10]
  ])('counts as unchanged for a Contest %s', async (_label, offset) => {
    const { end, sent } = endAround(offset);
    const event = makeEvent({ endsAt: end });

    const response = await edit(event, { title: 'Renamed', endsAt: sent });

    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({ title: 'Renamed', endsAt: end });
  });

  it('counts as moved from the next minute on', async () => {
    const { end, sent } = endAround(-10);
    const event = makeEvent({ endsAt: end });

    const response = await edit(event, { endsAt: new Date(Date.parse(sent) + MINUTE).toISOString() });

    expect(response.status).toBe(400);
    expect(response.body.error).toBe('An ended event cannot have its end moved');
  });
});

describe('a past end on a started Event', () => {
  it('closes the Contest at the time of the request, and the next sweep posts the closing Notice', async () => {
    const event = makeEvent();
    await sweepEvents();
    const asked = Date.now();

    const response = await edit(event, { endsAt: at(-5) });

    expect(response.status).toBe(200);
    const end = Date.parse(response.body.data.endsAt);
    expect(end).toBeGreaterThanOrEqual(asked);
    expect(end).toBeLessThanOrEqual(Date.now());
    expect((await enter(event)).status).toBe(409);
    expect(subjects()).toEqual(['Build-off']);

    await request(app).get('/api/events');

    expect(subjects()).toEqual(['Build-off', 'Build-off has closed']);
  });

  it('answers 400 when it is before the start', async () => {
    const event = makeEvent();

    const response = await edit(event, { endsAt: at(-90) });

    expect(response.status).toBe(400);
    expect(response.body.error).toBe('End must be after start');
    expect(Event.findById(event.id).ends_at).toBe(event.ends_at);
  });
});

describe('a scheduled Contest moved wholly into the past', () => {
  it('stores the dates as sent, beside a Contest that ran between them and now', async () => {
    makeEvent({ title: 'Earlier', ...WINDOWS.ended });
    const event = makeEvent(WINDOWS.scheduled);
    const window = { startsAt: at(-300), endsAt: at(-240) };

    const response = await edit(event, window);

    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject(window);
  });
});

describe('the order of the checks', () => {
  it.each([
    ['the type before the start', { type: 'announcement', startsAt: at(-90) }, 'An event type cannot be changed'],
    ['the start before the end', { startsAt: at(-90), endsAt: at(90) }, 'A started event cannot have its start moved'],
    ['the end before the overlap', { endsAt: at(90) }, 'An ended event cannot have its end moved']
  ])('answers for %s', async (_label, body, error) => {
    const event = makeEvent(WINDOWS.ended);
    makeEvent({ title: 'Next', ...WINDOWS.scheduled });

    const response = await edit(event, body);

    expect(response.status).toBe(400);
    expect(response.body.error).toBe(error);
  });
});

describe('an Event that changes while its Poster is saved', () => {
  it('answers 409 when it is canceled, and keeps the old Poster only', async () => {
    const event = await withPoster();
    const before = posters();
    holdPosterWrites(1, async () => { expect((await cancel(event)).status).toBe(200); });

    const response = await edit(event, { posterImage: TINY_PNG });

    expect(response.status).toBe(409);
    expect(response.body.error).toBe('A canceled event cannot be changed');
    expect(Event.findById(event.id).poster_image).toBe(event.poster_image);
    expect(posters()).toEqual(before);
    expect(before).toContain(event.poster_image);
  });

  it('answers 400 to a moved end when it ends, and keeps the old Poster only', async () => {
    const event = await withPoster();
    const before = posters();
    const end = at(-1);
    holdPosterWrites(1, () => db.prepare('UPDATE events SET ends_at = ? WHERE id = ?').run(end, event.id));

    const response = await edit(event, { posterImage: TINY_PNG, endsAt: at(240) });

    expect(response.status).toBe(400);
    expect(response.body.error).toBe('An ended event cannot have its end moved');
    expect(Event.findById(event.id)).toMatchObject({ ends_at: end, poster_image: event.poster_image });
    expect(posters()).toEqual(before);
  });

  it('answers 404 when it is deleted, and leaves no file', async () => {
    const event = makeEvent(WINDOWS.scheduled);
    const before = posters();
    holdPosterWrites(1, async () => {
      expect((await request(app).delete(`/api/events/${event.id}`).set(authHeader(admin()))).status).toBe(200);
    });

    const response = await edit(event, { posterImage: TINY_PNG });

    expect(response.status).toBe(404);
    expect(posters()).toEqual(before);
    expect(editLines()).toBe(0);
  });

  it('leaves one file after two Poster edits at once, the one the Event uses', async () => {
    const event = await withPoster();
    const others = posters().filter((file) => file !== event.poster_image);
    holdPosterWrites(2);

    const answers = await Promise.all([edit(event, { posterImage: TINY_PNG }), edit(event, { posterImage: TINY_PNG })]);

    expect(answers.map((response) => response.status)).toEqual([200, 200]);
    expect(posters()).toEqual([...others, Event.findById(event.id).poster_image].sort());
  });
});

describe('a Poster edit whose write fails', () => {
  it('answers 500, keeps the old Poster only, and works again', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const event = await withPoster();
    const before = stored(event);
    db.exec("CREATE TRIGGER fail_edit BEFORE UPDATE ON events BEGIN SELECT RAISE(ABORT, 'refused'); END");

    const failed = await edit(event, { posterImage: TINY_PNG });

    expect(failed.status).toBe(500);
    expect(stored(event)).toEqual(before);

    db.exec('DROP TRIGGER fail_edit');
    expect((await edit(event, { posterImage: TINY_PNG })).status).toBe(200);
    expect(posters()).not.toContain(event.poster_image);
  });
});
