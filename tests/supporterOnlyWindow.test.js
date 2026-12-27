import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'module';
import fs from 'fs';
import path from 'path';
import { app, request, db, paths, Event } from './context.js';
import { createUser, authHeader, worldPayload, announceContest } from './helpers.js';

const require = createRequire(import.meta.url);
const { sweepSupporterExpiry } = require('../src/utils/sweepSupporterExpiry');

/**
 * The Supporter-only window as a whole: who can get one, what each end does to the pin and the log, and
 * what stays when a step fails or another request comes in between. The clock is the fake `Date`.
 */

const DAY = 24 * 60 * 60 * 1000;
const START = new Date('2026-12-01T12:00:00.000Z');
const at = (days) => new Date(START.getTime() + days * DAY).toISOString();
const later = (days) => vi.setSystemTime(new Date(at(days)));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(START);
  // The sweep reads the whole table, so no window of an earlier test may be due.
  db.prepare('UPDATE worlds SET supporter_only = 0, supporter_until = NULL').run();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const admin = () => createUser({ accountType: 'admin' });
const publish = async (user, over = {}) => {
  const res = await request(app).post('/api/worlds').set(authHeader(user)).send(worldPayload(over));
  expect(res.status).toBe(201);
  return res.body.data.id;
};
const flag = (user, id, body) =>
  request(app).put(`/api/worlds/${id}/supporter-only`).set(authHeader(user)).send(body);
const turnOn = (user, id, body = {}) => flag(user, id, { supporterOnly: true, ...body });
const turnOff = (user, id) => flag(user, id, { supporterOnly: false });
const pin = async (user, id) => expect((await request(app).put(`/api/worlds/${id}/pin`).set(authHeader(user))).status).toBe(200);
const unpin = (user, id) => request(app).delete(`/api/worlds/${id}/pin`).set(authHeader(user));
const publicStatus = async (id) => (await request(app).get(`/api/worlds/${id}/content`)).status;

const row = (id) => db.prepare('SELECT * FROM worlds WHERE id = ?').get(id);
const scheduleOf = (id) => db.prepare('SELECT tier, opens_at FROM supporter_schedule WHERE world_id = ? ORDER BY tier').all(id);
const log = (id) => db.prepare(
  'SELECT action, actor_id AS actor, target_user_id AS target, snippet FROM audit_log WHERE target_id = ? ORDER BY id'
).all(id);
const actions = (id) => log(id).map((entry) => entry.action);
const area = (id) => ({
  public: fs.existsSync(path.join(paths.WORLDS_DIR, `${id}.json`)),
  private: fs.existsSync(path.join(paths.SUPPORTER_PRIVATE_DIR, `${id}.json`))
});
const PUBLIC = { public: true, private: false };
const PRIVATE = { public: false, private: true };

/** Everything a window can change. */
const state = (id) => ({ row: row(id), schedule: scheduleOf(id), log: log(id), area: area(id) });

/** The entries written since `before`, a log read earlier. */
const since = (id, before) => log(id).slice(before.length);

/** A pinned Supporter-only World that ends in one day. */
const timed = (user, over = {}) => publish(user, { supporterOnly: true, supporterDays: 1, ...over });

const contest = () => Event.create({
  type: 'contest', title: 'Sedge Landing Contest', bannerText: 'Build', body: 'Build a world', startsAt: at(-1), endsAt: at(30)
});
const enter = (event) => publish(createUser(), { contestEventId: event.id });

/** An Entry with a window. No route can make one, so the row and the file are set directly. */
const entryWithWindow = async (until) => {
  const id = await enter(contest());
  db.prepare('UPDATE worlds SET supporter_only = 1, supporter_until = ?, pinned_at = ? WHERE id = ?').run(until, at(-1), id);
  fs.renameSync(path.join(paths.WORLDS_DIR, `${id}.json`), path.join(paths.SUPPORTER_PRIVATE_DIR, `${id}.json`));
  return id;
};

afterEach(() => db.prepare('UPDATE events SET cancelled_at = ? WHERE cancelled_at IS NULL').run(at(0)));

const ENTRY_REFUSED = { success: false, error: 'A contest entry cannot be Supporter-only' };

describe('a contest Entry', () => {
  it('is refused a window while its contest runs, and nothing changes', async () => {
    const id = await enter(contest());
    const before = state(id);

    const res = await turnOn(admin(), id);

    expect(res.status).toBe(400);
    expect(res.body).toEqual(ENTRY_REFUSED);
    expect(state(id)).toEqual(before);
  });

  it('is refused a window after its contest is Decided, and nothing changes', async () => {
    const event = contest();
    await announceContest(event, [{ place: 1, world: 'Decided Winner', author: 'decided-author' }]);
    expect(Event.findById(event.id).results_announced_at).toBeTruthy();
    const { id } = db.prepare('SELECT id FROM worlds WHERE contest_event_id = ?').get(event.id);
    const before = state(id);

    const res = await turnOn(admin(), id);

    expect(res.status).toBe(400);
    expect(res.body).toEqual(ENTRY_REFUSED);
    expect(state(id)).toEqual(before);
  });

  it('hears about a bad end date first', async () => {
    const res = await turnOn(admin(), await enter(contest()), { supporterUntil: at(-1) });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/future/);
  });

  it('is refused a new window when an old one has passed, and nothing changes', async () => {
    const id = await entryWithWindow(at(1));
    later(2);
    const before = state(id);

    const res = await turnOn(admin(), id, { supporterDays: 3 });

    expect(res.status).toBe(400);
    expect(res.body).toEqual(ENTRY_REFUSED);
    expect(state(id)).toEqual(before);
  });

  it('can get a window once it is withdrawn', async () => {
    const id = await enter(contest());
    const staff = admin();
    expect((await request(app).delete(`/api/worlds/${id}/contest`).set(authHeader(staff))).status).toBe(200);

    expect((await turnOn(staff, id)).status).toBe(200);

    expect(row(id).supporter_only).toBe(1);
    expect(area(id)).toEqual(PRIVATE);
  });

  it('that already has a window can change its end date, and staff can end it', async () => {
    const id = await entryWithWindow(at(5));
    const staff = admin();

    expect((await turnOn(staff, id, { supporterDays: 9 })).status).toBe(200);
    expect(row(id).supporter_until).toBe(at(9));

    expect((await turnOff(staff, id)).status).toBe(200);
    expect(row(id).supporter_only).toBe(0);
    expect(area(id)).toEqual(PUBLIC);
  });
});

describe('the log of a publish', () => {
  it('holds a plain end date, after the pin', async () => {
    const author = admin();

    const id = await timed(author);

    expect(log(id)).toEqual([
      { action: 'listing_supporter_only', actor: author.id, target: null, snippet: null },
      { action: 'listing_pinned', actor: author.id, target: null, snippet: null },
      { action: 'listing_supporter_until', actor: author.id, target: null, snippet: at(1) }
    ]);
  });
});

describe('the end of a window', () => {
  it('by staff unpins the listing, and logs both under the staff account', async () => {
    const author = admin();
    const staff = admin();
    const id = await timed(author);
    const before = log(id);

    expect((await turnOff(staff, id)).status).toBe(200);

    expect(row(id)).toMatchObject({ supporter_only: 0, pinned_at: null });
    expect(since(id, before)).toEqual(['listing_supporter_only_cleared', 'listing_unpinned']
      .map((action) => ({ action, actor: staff.id, target: author.id, snippet: null })));
  });

  it('by the sweep unpins the listing, and logs both with no actor', async () => {
    const id = await timed(admin());
    const before = log(id);
    later(2);

    expect(await sweepSupporterExpiry()).toBe(1);

    expect(row(id)).toMatchObject({ supporter_only: 0, pinned_at: null });
    expect(since(id, before)).toEqual(['listing_supporter_expired', 'listing_unpinned']
      .map((action) => ({ action, actor: null, target: null, snippet: null })));
  });

  it('writes no unpin entry for a listing that is not pinned', async () => {
    const staff = admin();
    const [byStaff, byDate] = [await timed(staff), await timed(staff)];
    await unpin(staff, byStaff);
    await unpin(staff, byDate);

    await turnOff(staff, byStaff);
    later(2);
    await sweepSupporterExpiry();

    expect(actions(byStaff).slice(3)).toEqual(['listing_supporter_only_cleared']);
    expect(actions(byDate).slice(3)).toEqual(['listing_supporter_expired']);
  });

  it.each([
    ['takes a pin that staff set before the end date', 0.5, null],
    ['keeps a pin that staff set after the end date', 1.5, at(1.5)]
  ])('by the sweep %s', async (_name, pinnedOn, left) => {
    const staff = admin();
    const id = await timed(staff);
    later(pinnedOn);
    await pin(staff, id);
    later(2);

    await sweepSupporterExpiry();

    expect(row(id)).toMatchObject({ supporter_only: 0, pinned_at: left });
    expect(actions(id).includes('listing_unpinned')).toBe(left === null);
  });

  it('changes nothing on a pinned listing that has no window', async () => {
    const staff = admin();
    const id = await publish(createUser());
    await pin(staff, id);
    const before = state(id);

    expect((await turnOff(staff, id)).status).toBe(200);

    expect(state(id)).toEqual(before);
  });

  it('is the date’s when staff turn it off after the date and before the sweep', async () => {
    const staff = admin();
    const id = await timed(staff);
    const before = log(id);
    later(2);

    expect((await turnOff(staff, id)).status).toBe(200);

    expect(area(id)).toEqual(PUBLIC);
    expect(since(id, before)).toEqual(['listing_supporter_expired', 'listing_unpinned']
      .map((action) => ({ action, actor: null, target: null, snippet: null })));
  });

  it('comes exactly at the end date, for the sweep and for the entitlement lists', async () => {
    const staff = admin();
    const id = await timed(staff);
    const reader = createUser();
    require('../src/models/PatreonLink').link({
      userId: reader.id, patreonUserId: `p-${reader.id}`, tier: 'supporter', pledgeStart: at(-30), checkedAt: at(0)
    });
    const lists = async () => {
      const { items, expired } = (await request(app).get('/api/supporter-content/entitlement').set(authHeader(reader))).body.data;
      return { current: items.some((item) => item.id === id), expired: expired.some((item) => item.id === id) };
    };

    vi.setSystemTime(Date.parse(at(1)) - 1);
    expect(await lists()).toEqual({ current: true, expired: false });
    expect(await sweepSupporterExpiry()).toBe(0);

    later(1);
    expect(await lists()).toEqual({ current: false, expired: true });
    expect(await sweepSupporterExpiry()).toBe(1);
  });
});

describe('cached copies that stay behind', () => {
  const copyOf = (id) => path.join(paths.SUPPORTER_PRIVATE_DIR, `processed-${id}-v1-r1-a.json`);
  const cannotList = () => { vi.spyOn(fs.promises, 'readdir').mockRejectedValueOnce(new Error('EMFILE')); };
  // A directory holds the copy's name, and unlink refuses it.
  const cannotDelete = (id) => fs.mkdirSync(copyOf(id));

  it.each([
    ['listed', 'staff', cannotList],
    ['listed', 'the sweep', cannotList],
    ['deleted', 'staff', cannotDelete],
    ['deleted', 'the sweep', cannotDelete]
  ])('because they cannot be %s: a window that %s end is over and logged', async (_what, who, breakCopies) => {
    const staff = admin();
    const id = await timed(staff);
    const before = actions(id);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    breakCopies(id);

    if (who === 'staff') {
      expect((await turnOff(staff, id)).status).toBe(200);
    } else {
      later(2);
      expect(await sweepSupporterExpiry()).toBe(1);
    }

    expect(row(id).supporter_only).toBe(0);
    expect(area(id)).toEqual(PUBLIC);
    const ended = who === 'staff' ? 'listing_supporter_only_cleared' : 'listing_supporter_expired';
    expect(actions(id).slice(before.length)).toEqual([ended, 'listing_unpinned']);
    expect(errors).toHaveBeenCalledTimes(1);
    expect(errors.mock.calls[0][0]).toContain(id);
  });

  it('do not keep the copies after them', async () => {
    const id = await timed(admin());
    const next = path.join(paths.SUPPORTER_PRIVATE_DIR, `processed-${id}-v1-r1-b.json`);
    cannotDelete(id);
    fs.writeFileSync(next, '{}');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    later(2);

    await sweepSupporterExpiry();

    expect(fs.existsSync(next)).toBe(false);
  });
});

describe('two windows that are due, when staff act on the second during the first one’s cleanup', () => {
  /** Run `act` on the window that still waits, once, when the first cleanup lists its copies. */
  const sweepWhile = async (ids, act) => {
    const { readdir } = fs.promises;
    let second;
    vi.spyOn(fs.promises, 'readdir').mockImplementationOnce(async (...args) => {
      second = ids.find((id) => row(id).supporter_only === 1);
      await act(second);
      return readdir(...args);
    });
    later(2);
    const finished = await sweepSupporterExpiry();
    expect(second).toBeTruthy();
    return { second, finished };
  };

  it('keeps a new window, with its content private and no end entry for it', async () => {
    const staff = admin();
    const ids = [await timed(staff), await timed(staff)];

    const { second, finished } = await sweepWhile(ids, async (id) => {
      expect((await turnOn(staff, id, { supporterDays: 3 })).status).toBe(200);
    });

    expect(finished).toBe(1);
    expect(row(second)).toMatchObject({ supporter_only: 1, supporter_until: at(5), supporter_expired_at: null });
    expect(area(second)).toEqual(PRIVATE);
    expect(await publicStatus(second)).toBe(403);
    // The one end entry is the old window's, before the new one starts.
    expect(actions(second).slice(3)).toEqual([
      'listing_supporter_expired', 'listing_unpinned', 'listing_supporter_only', 'listing_supporter_until'
    ]);
  });

  it.each([
    ['ended', async (staff, id) => expect((await turnOff(staff, id)).status).toBe(200), 1],
    ['removed', async (staff, id) => expect((await request(app).delete(`/api/worlds/${id}`).set(authHeader(staff))).status).toBe(200), 0]
  ])('writes no second end entry for a listing that staff %s', async (_what, act, ends) => {
    const staff = admin();
    const ids = [await timed(staff), await timed(staff)];

    const { second, finished } = await sweepWhile(ids, (id) => act(staff, id));

    expect(finished).toBe(1);
    expect(actions(second).filter((action) => action === 'listing_supporter_expired')).toHaveLength(ends);
    expect(actions(second)).not.toContain('listing_supporter_only_cleared');
  });
});

describe('a new window after a passed one', () => {
  const SCHEDULE = { days: { supporter_top: 1, supporter: 2 }, goPublic: true };

  /** Reopen a passed window with or without a sweep first, and give all it left, apart from what is random. */
  const reopen = async (staff, { sweep, pinLate }) => {
    const id = await publish(staff, { supporterOnly: true, supporterSchedule: { days: { supporter_plus: 1 }, goPublic: true } });
    later(1.5);
    if (pinLate) await pin(staff, id);
    later(2);
    if (sweep) await sweepSupporterExpiry();
    const renames = vi.spyOn(fs, 'renameSync');

    expect((await turnOn(staff, id, { supporterSchedule: SCHEDULE })).status).toBe(200);

    const moves = renames.mock.calls.length;
    renames.mockRestore();
    vi.setSystemTime(START);
    const { row: { id: _id, content_file: _content, thumbnail_file: _thumbnail, ...columns }, ...rest } = state(id);
    return { moves, left: { columns, ...rest } };
  };

  it.each([
    ['the publish pin', false, null, ['listing_unpinned']],
    ['a pin set after the end date', true, at(1.5), []]
  ])('gives the same result with and without a sweep in between, with %s', async (_name, pinLate, pinnedAt, unpinned) => {
    const staff = admin();

    const swept = await reopen(staff, { sweep: true, pinLate });
    const unswept = await reopen(staff, { sweep: false, pinLate });

    expect(unswept.left).toEqual(swept.left);
    expect(unswept.left.area).toEqual(PRIVATE);
    // Without a sweep the content never leaves the private area.
    expect(unswept.moves).toBe(0);
    expect(unswept.left.columns).toMatchObject({
      supporter_only: 1, supporter_until: at(5), supporter_expired_at: null, pinned_at: pinnedAt
    });
    expect(unswept.left.log.slice(4)).toEqual([
      ...['listing_supporter_expired', ...unpinned].map((action) => ({ action, actor: null, target: null, snippet: null })),
      { action: 'listing_supporter_only', actor: staff.id, target: null, snippet: null },
      { action: 'listing_supporter_until', actor: staff.id, target: null, snippet: at(5) },
      { action: 'listing_supporter_schedule', actor: staff.id, target: null, snippet: `supporter_plus=${at(3)} supporter=${at(3)} public=${at(5)}` }
    ]);
  });
});

describe('a content file that cannot move', () => {
  const cannotMove = () => {
    vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw new Error('EBUSY'); });
    vi.spyOn(console, 'error').mockImplementation(() => {});
  };

  it('leaves a listing public when a window opens', async () => {
    const id = await publish(createUser());
    const before = state(id);
    cannotMove();

    const res = await turnOn(admin(), id, { supporterSchedule: { days: { supporter_top: 1 }, goPublic: true } });

    expect(res.status).toBe(500);
    expect(state(id)).toEqual(before);
    expect(before.area).toEqual(PUBLIC);
    expect(await publicStatus(id)).toBe(200);
  });

  it('leaves the window, the pin and the private content when staff end it', async () => {
    const staff = admin();
    const id = await publish(staff, { supporterOnly: true, supporterSchedule: { days: { supporter_top: 5 }, goPublic: true } });
    const before = state(id);
    cannotMove();

    expect((await turnOff(staff, id)).status).toBe(500);

    expect(state(id)).toEqual(before);
    expect(before.area).toEqual(PRIVATE);
    expect(before.row.pinned_at).toBeTruthy();
    expect(await publicStatus(id)).toBe(403);
  });

  it('leaves the first of two due windows for the next sweep, and the second one ends', async () => {
    const staff = admin();
    const ids = [await timed(staff), await timed(staff)];
    later(2);
    cannotMove();

    expect(await sweepSupporterExpiry()).toBe(1);
    expect(ids.map((id) => row(id).supporter_only).sort()).toEqual([0, 1]);

    expect(await sweepSupporterExpiry()).toBe(1);
    expect(ids.map((id) => row(id).supporter_only)).toEqual([0, 0]);
  });
});

describe('a row write that fails', () => {
  const failOn = (statement) => {
    db.exec(`CREATE TEMP TRIGGER fail_window BEFORE ${statement} BEGIN SELECT RAISE(ABORT, 'disk full'); END`);
    vi.spyOn(console, 'error').mockImplementation(() => {});
  };
  afterEach(() => db.exec('DROP TRIGGER IF EXISTS fail_window'));

  it('leaves the content public when a window opens', async () => {
    const id = await publish(createUser());
    const before = state(id);
    failOn('INSERT ON supporter_schedule');

    expect((await turnOn(admin(), id, { supporterSchedule: { days: { supporter_top: 1 }, goPublic: true } })).status).toBe(500);

    expect(state(id)).toEqual(before);
    expect(before.area).toEqual(PUBLIC);
  });

  it('leaves the content private when staff end a window', async () => {
    const staff = admin();
    const id = await timed(staff);
    const before = state(id);
    failOn('UPDATE OF pinned_at ON worlds');

    expect((await turnOff(staff, id)).status).toBe(500);

    expect(state(id)).toEqual(before);
    expect(before.area).toEqual(PRIVATE);
  });
});
