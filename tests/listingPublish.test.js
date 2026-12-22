import { describe, it, expect, vi, afterEach } from 'vitest';
import { createRequire } from 'module';
import fs from 'fs';
import path from 'path';
import { app, request, db, paths, Event } from './context.js';
import { createUser, authHeader, worldPayload, TINY_PNG } from './helpers.js';

const require = createRequire(import.meta.url);
const { removeRows } = require('../src/models/ListingRemoval');
const MarkPicks = require('../src/models/MarkPicks');
const Setting = require('../src/models/Setting');
const { publishListing } = require('../src/models/ListingPublish');
const { saveAvatar, saveEventPoster, savePendingThumbnail } = require('../src/utils/fileStorage');
const { LISTING_REVIEW } = require('../src/config/listingReview');

/**
 * A new listing is stored complete, or nothing of it stays. Tests hold or break the real file writes, and
 * fail the database with a trigger.
 */

const at = (offsetMinutes) => new Date(Date.now() + offsetMinutes * 60 * 1000).toISOString();
const admin = () => createUser({ accountType: 'admin' });
const post = (user, over = {}) => request(app).post('/api/worlds').set(authHeader(user)).send(worldPayload(over));
const seedListing = async (over = {}) => {
  const res = await post(createUser(), over);
  expect(res.status).toBe(201);
  return res.body.data.id;
};
const component = (name) => seedListing({ name, kind: 'entity' });
const contest = () => Event.create({
  type: 'contest', title: 'Sedge Landing Contest', bannerText: 'Build', body: 'Build a world', startsAt: at(-60), endsAt: at(60)
});
const ids = (rows) => rows.map((row) => row.id);

const FILE_DIRS = [paths.WORLDS_DIR, paths.SUPPORTER_PRIVATE_DIR, paths.THUMBNAILS_DIR];
const TABLES = ['worlds', 'world_mark_picks', 'listing_dependencies', 'listing_compatibility', 'supporter_schedule', 'audit_log', 'signals'];

/** Everything a publish can leave behind: the files, and the row count of each table it writes. */
const stored = () => ({
  files: FILE_DIRS.map((dir) => fs.readdirSync(dir).sort()),
  rows: Object.fromEntries(TABLES.map((table) => [table, db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n]))
});

const { writeFile } = fs.promises;
const isContent = (file) => String(file).endsWith('.json');

/** Hold the content writes until `count` have started, run `action`, then let them finish. */
const holdContentWrites = (count, action = () => {}) => {
  let started = 0;
  let release;
  const released = new Promise((resolve) => { release = resolve; });
  vi.spyOn(fs.promises, 'writeFile').mockImplementation(async (file, ...rest) => {
    if (isContent(file)) {
      started += 1;
      if (started === count) {
        action();
        release();
      }
      await released;
    }
    return writeFile(file, ...rest);
  });
};

/** Store half of a matching file, run `after` on it, then fail as a full disk does. */
const breakWrite = (matches, after = () => {}) => {
  vi.spyOn(fs.promises, 'writeFile').mockImplementation(async (file, data, ...rest) => {
    if (!matches(file)) return writeFile(file, data, ...rest);
    await writeFile(file, data.slice(0, Math.ceil(data.length / 2)));
    after(file);
    throw new Error('ENOSPC');
  });
};

/** Fail a statement inside the transaction, as a database error would. */
const failOn = (statement) =>
  db.exec(`CREATE TEMP TRIGGER fail_publish BEFORE ${statement} BEGIN SELECT RAISE(ABORT, 'disk full'); END`);

const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => {});

afterEach(() => {
  vi.restoreAllMocks();
  db.exec('DROP TRIGGER IF EXISTS fail_publish');
});

describe('a linked listing deleted during the save', () => {
  it('leaves out a compatible World and stores the others', async () => {
    const [first, gone, last] = [await seedListing(), await seedListing(), await seedListing()];
    holdContentWrites(1, () => removeRows([gone]));

    const res = await post(createUser(), { kind: 'entity', compatibleWorlds: [first, gone, last] });

    expect(res.status).toBe(201);
    expect(ids(res.body.data.compatibleWorlds)).toEqual([first, last]);
  });

  it('leaves out a required dependency and stores the others', async () => {
    const [first, gone, last] = [await component('A'), await component('B'), await component('C')];
    holdContentWrites(1, () => removeRows([gone]));

    const res = await post(createUser(), { requiredDependencies: [first, gone, last] });

    expect(res.status).toBe(201);
    expect(res.body.data.requiredDependencies).toMatchObject([{ id: first, status: 'ok' }, { id: last, status: 'ok' }]);
  });
});

describe('a link that was missing before the publish', () => {
  it.each([
    ['compatible World', { kind: 'entity', compatibleWorlds: ['no-such-listing'] }, 'WORLD_NOT_FOUND'],
    ['required dependency', { requiredDependencies: ['no-such-listing'] }, 'SOURCE_NOT_FOUND']
  ])('answers 404 for a %s and stores nothing', async (_label, over, code) => {
    const before = stored();

    const res = await post(createUser(), over);

    expect(res.status).toBe(404);
    expect(res.body.code).toBe(code);
    expect(stored()).toEqual(before);
  });
});

describe('a contest entry that changes during the save', () => {
  it('takes one of two entries sent together by one account', async () => {
    const event = contest();
    const user = createUser();
    const before = stored();
    holdContentWrites(2);

    const answers = await Promise.all([
      post(user, { name: 'First', contestEventId: event.id }),
      post(user, { name: 'Second', contestEventId: event.id })
    ]);

    expect(answers.map((res) => res.status).sort()).toEqual([201, 409]);
    const refused = answers.find((res) => res.status === 409);
    const kept = answers.find((res) => res.status === 201).body.data;
    expect(refused.body).toEqual({
      success: false,
      code: 'CONTEST_ALREADY_ENTERED',
      error: `You have already entered "${kept.name}" in Sedge Landing Contest. Withdraw it first to enter something else.`
    });
    const after = stored();
    expect(after.rows.worlds).toBe(before.rows.worlds + 1);
    expect(after.rows.signals).toBe(before.rows.signals + 1);
    expect(after.files.flat()).toHaveLength(before.files.flat().length + 2);
  });

  it('refuses the entry when the contest ends, and stores nothing', async () => {
    const event = contest();
    const user = createUser();
    const before = stored();
    holdContentWrites(1, () => Event.update(event.id, { startsAt: at(-120), endsAt: at(-60) }));

    const res = await post(user, { contestEventId: event.id });

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('CONTEST_NOT_ACTIVE');
    expect(stored()).toEqual(before);
  });
});

const PICKS = [{ entityId: 'e1', mediaId: 'start' }];

describe('a step that fails inside the transaction', () => {
  // The second link fails, so the row, the picks and the first link are there to roll back.
  it.each([
    ['public World', createUser, { markPicks: PICKS }],
    ['Supporter-only World', admin, {
      markPicks: PICKS, supporterOnly: true, supporterSchedule: { days: { supporter_top: 5, supporter_plus: 5, supporter: 5 }, goPublic: true }
    }]
  ])('leaves nothing of a %s', async (_label, account, over) => {
    const links = [await component('A'), await component('B')];
    const user = account();
    Setting.set(LISTING_REVIEW, true);
    const before = stored();
    quiet();
    failOn(`INSERT ON listing_dependencies WHEN NEW.source_id = '${links[1]}'`);

    const res = await post(user, { ...over, requiredDependencies: links });

    expect(res.status).toBe(500);
    expect(stored()).toEqual(before);
  });
});

describe('a file that cannot be written', () => {
  it('leaves no row, no thumbnail and no partial content', async () => {
    const user = createUser();
    const before = stored();
    quiet();
    breakWrite(isContent);

    const res = await post(user);

    expect(res.status).toBe(500);
    expect(fs.promises.writeFile).toHaveBeenCalledTimes(2);
    expect(stored()).toEqual(before);
  });
});

describe('the audit entries of a publish', () => {
  it('come in order, with the Auto-approval last', async () => {
    Setting.set(LISTING_REVIEW, true);
    const user = admin();

    const res = await post(user, {
      supporterOnly: true, supporterSchedule: { days: { supporter_top: 5, supporter_plus: 5, supporter: 5 }, goPublic: true }
    });

    expect(res.status).toBe(201);
    expect(db.prepare('SELECT action, actor_id FROM audit_log WHERE target_id = ? ORDER BY id').all(res.body.data.id)).toEqual(
      ['listing_supporter_only', 'listing_pinned', 'listing_supporter_schedule', 'listing_auto_approved']
        .map((action) => ({ action, actor_id: user.id }))
    );
  });
});

/** Publish through the module itself. */
const publishDirect = (over = {}) => {
  const { name, description, thumbnail, contentData } = worldPayload();
  return publishListing({
    author: createUser(), fields: { name, description, kind: 'world' }, thumbnail, content: contentData, ...over
  });
};

/** Make a file undeletable the way a disk can: a directory holds its name, and unlink refuses it. */
const block = (file) => {
  fs.unlinkSync(file);
  fs.mkdirSync(file);
};

const isImage = (file) => !isContent(file);
const logLine = (log, text) => log.mock.calls.map(([line]) => String(line)).find((line) => line.includes(text));

describe('the module', () => {
  it('returns the row as it is after the last write', async () => {
    const until = at(60);

    const { row, autoApproved } = await publishDirect({ author: admin(), supporter: { until, scheduleRows: [] } });

    expect(row).toMatchObject({ supporter_only: 1, supporter_until: until, moderation_state: 'approved' });
    expect(row.pinned_at).toBeTruthy();
    expect(autoApproved).toBe(false);
  });

  it.each([['world', 1], ['entity', 0]])('stores Mark picks for a %s: %i', async (kind, count) => {
    const { row } = await publishDirect({ fields: { name: 'Picked', description: '', kind }, markPicks: PICKS });

    expect(MarkPicks.get(row.id)).toHaveLength(count);
  });

  it('stores nothing when the thumbnail cannot be written', async () => {
    const before = stored();
    quiet();
    breakWrite(isImage);

    await expect(publishDirect()).rejects.toThrow('ENOSPC');

    expect(fs.promises.writeFile).toHaveBeenCalledTimes(1);
    expect(stored()).toEqual(before);
  });

  it.each([
    ['content', isContent, isImage],
    ['thumbnail', isImage, isContent]
  ])('keeps the original error when the %s cannot be deleted, and logs the listing and the file', async (_label, stuck, other) => {
    const written = [];
    vi.spyOn(fs.promises, 'writeFile').mockImplementation(async (file, ...rest) => {
      await writeFile(file, ...rest);
      written.push(file);
      if (stuck(file)) block(file);
    });
    const log = quiet();
    failOn('INSERT ON worlds');

    await expect(publishDirect()).rejects.toThrow('disk full');

    const id = path.basename(written.find(isContent), '.json');
    expect(logLine(log, `Listing ${id}`)).toContain(path.basename(written.find(stuck)));
    expect(fs.existsSync(written.find(other))).toBe(false);
  });
});

describe('the shared image save', () => {
  const images = () => [paths.AVATARS_DIR, paths.EVENT_POSTERS_DIR, paths.PENDING_DIR].map((dir) => fs.readdirSync(dir));

  it.each([
    ['avatar', saveAvatar],
    ['event poster', saveEventPoster],
    ['pending thumbnail', savePendingThumbnail]
  ])('leaves no partial %s', async (_label, save) => {
    const before = images();
    quiet();
    breakWrite(isImage);

    await expect(save(TINY_PNG)).rejects.toThrow('ENOSPC');

    expect(images()).toEqual(before);
  });

  it('keeps the original error when its own partial file cannot be deleted, and logs the file', async () => {
    let partial;
    const log = quiet();
    breakWrite(isImage, (file) => {
      partial = file;
      block(file);
    });

    await expect(saveAvatar(TINY_PNG)).rejects.toThrow('ENOSPC');

    expect(logLine(log, 'partial')).toContain(path.basename(partial));
  });
});

const { readFile } = fs.promises;
const REDUCED_FIELDS = ['id', 'kind', 'name', 'created_at', 'updated_at', 'moderation_state'];

/** The reduced reply that a stored listing's own row gives. */
const reducedReply = (row) => ({
  success: true,
  data: Object.fromEntries(REDUCED_FIELDS.map((field) => [field, row[field]]))
});

const rowsOf = (user) => db.prepare('SELECT * FROM worlds WHERE author_id = ?').all(user.id);

describe('a stored listing whose reply cannot be built', () => {
  it.each([['live', false, 'approved'], ['pending', true, 'pending']])(
    'answers 201 with the reduced reply for a %s listing',
    async (_label, review, state) => {
      Setting.set(LISTING_REVIEW, review);
      const user = createUser();
      const log = quiet();
      vi.spyOn(fs.promises, 'readFile').mockImplementation(async (file, ...rest) => {
        if (isContent(file)) throw new Error('EIO');
        return readFile(file, ...rest);
      });

      const res = await post(user);

      expect(res.status).toBe(201);
      const rows = rowsOf(user);
      expect(rows).toHaveLength(1);
      expect(rows[0].moderation_state).toBe(state);
      expect(res.body).toEqual(reducedReply(rows[0]));
      expect(logLine(log, `Listing ${rows[0].id}`)).toBeDefined();
    }
  );

  it('answers 201 with the reduced reply when the listing is deleted first', async () => {
    const user = createUser();
    quiet();
    let row;
    vi.spyOn(fs.promises, 'readFile').mockImplementation(async (file, ...rest) => {
      if (isContent(file) && !row) {
        [row] = rowsOf(user);
        const removed = await request(app).delete(`/api/worlds/${row.id}`).set(authHeader(user));
        expect(removed.status).toBe(200);
      }
      return readFile(file, ...rest);
    });

    const res = await post(user);

    expect(res.status).toBe(201);
    expect(res.body).toEqual(reducedReply(row));
    expect(rowsOf(user)).toEqual([]);
  });
});
