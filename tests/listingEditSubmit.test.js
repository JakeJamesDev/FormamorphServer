import { describe, it, expect, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { app, request, db, paths } from './context.js';
import { createUser, authHeader, worldPayload } from './helpers.js';

const require = createRequire(import.meta.url);
const ListingEdit = require('../src/models/ListingEdit');
const MarkPicks = require('../src/models/MarkPicks');
const Dependency = require('../src/models/Dependency');
const Compatibility = require('../src/models/Compatibility');

/**
 * The update route's live path through the Listing edit module's Submit. Tests enter through HTTP; the
 * file-failure case calls Submit, with a directory at the live content name on the real storage directories.
 */

const tag = () => Math.random().toString(16).slice(2, 8);
const admin = () => createUser({ username: `admin-${tag()}`, accountType: 'admin' });
const mod = () => createUser({ username: `mod-${tag()}`, accountType: 'mod' });
const person = (name) => createUser({ username: `${name}-${tag()}` });

const setReview = (value) =>
  request(app).put('/api/settings/listing_review').set(authHeader(admin())).send({ value });
const publish = (user, over = {}) =>
  request(app).post('/api/worlds').set(authHeader(user)).send(worldPayload(over));
const edit = (id, user, body) => request(app).put(`/api/worlds/${id}`).set(authHeader(user)).send(body);
const approve = (id, user) => request(app).post(`/api/reviews/${id}/approve`).set(authHeader(user));
const reject = (id, user, body = {}) => request(app).post(`/api/reviews/${id}/reject`).set(authHeader(user)).send(body);
const ENTRY = { title: 'Update 1', body: 'The drowned quarter is walkable now.', date: '2026-08-01' };
const addEntry = (id, user, over = {}) =>
  request(app).post(`/api/worlds/${id}/changelog`).set(authHeader(user)).send({ ...ENTRY, ...over });
const editEntry = (id, entryId, user, body) =>
  request(app).put(`/api/worlds/${id}/changelog/${entryId}`).set(authHeader(user)).send(body);
const deleteEntry = (id, entryId, user) =>
  request(app).delete(`/api/worlds/${id}/changelog/${entryId}`).set(authHeader(user));
const entryIdsOf = (id) => db.prepare('SELECT id FROM world_changelog WHERE world_id = ?').all(id).map((row) => row.id);

const OTHER_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const rowOf = (id) => db.prepare('SELECT * FROM worlds WHERE id = ?').get(id);
const heldOf = (id) => db.prepare('SELECT * FROM pending_updates WHERE world_id = ?').get(id);
const picksOf = (id, held = false) => MarkPicks.get(id, { held });
const contentFor = (name) => ({ worldOverview: { name }, stats: [], locations: [], entities: [], traits: [], statUpdates: [] });

const STORAGE = () => [paths.PENDING_DIR, paths.THUMBNAILS_DIR, paths.WORLDS_DIR];
const filesIn = () => STORAGE().map((dir) => fs.readdirSync(dir).sort());

const liveContentPath = (row) => path.join(paths.WORLDS_DIR, row.content_file);
const thumbnailPath = (name) => path.join(paths.THUMBNAILS_DIR, name);
const pendingPath = (name) => path.join(paths.PENDING_DIR, name);

const LIVE_PICKS = [{ entityId: 'e1', mediaId: 'start' }];
const NEW_PICKS = [{ entityId: 'e1', mediaId: 'alt' }, { entityId: 'e2', mediaId: 'b' }];

describe('a staff edit beside a waiting Pending update', () => {
  it('applies, and leaves the author’s update, held files and held picks as they were', async () => {
    await setReview(false);
    const author = person('author');
    const id = (await publish(author, { name: 'Sedge Landing', markPicks: LIVE_PICKS })).body.data.id;
    await setReview(true);
    expect((await edit(id, author, {
      name: 'Sedge Landing Redux', thumbnail: OTHER_PNG, contentData: contentFor('Redux'), markPicks: LIVE_PICKS
    })).status).toBe(200);
    const held = heldOf(id);
    const heldPicks = picksOf(id, true);

    const res = await edit(id, mod(), { name: 'Moderated', contentData: contentFor('Moderated'), markPicks: NEW_PICKS });

    expect(res.status).toBe(200);
    expect(rowOf(id).name).toBe('Moderated');
    expect(JSON.parse(fs.readFileSync(liveContentPath(rowOf(id)), 'utf8')).worldOverview.name).toBe('Moderated');
    expect(picksOf(id)).toEqual(NEW_PICKS);
    expect(heldOf(id)).toEqual(held);
    expect(picksOf(id, true)).toEqual(heldPicks);
    expect(fs.existsSync(pendingPath(held.thumbnail_file))).toBe(true);
    expect(fs.existsSync(pendingPath(held.content_file))).toBe(true);
  });
});

describe('a refused live edit', () => {
  it('answers 400 for a refused image and writes no row and no file', async () => {
    await setReview(false);
    const author = person('author');
    const id = (await publish(author, { name: 'Keeps Itself' })).body.data.id;
    const before = rowOf(id);
    const files = filesIn();

    const res = await edit(id, author, {
      name: 'Changed', thumbnail: 'data:image/bmp;base64,AAAA', contentData: contentFor('Changed')
    });

    expect(res.status).toBe(400);
    expect(rowOf(id)).toEqual(before);
    expect(filesIn()).toEqual(files);
  });

  it('answers 400 for content past the size cap and writes no row and no file', async () => {
    await setReview(false);
    const author = person('author');
    const created = await request(app).post('/api/worlds').set(authHeader(author)).send({
      kind: 'prompt', name: 'Slow Burn', description: '', models: ['Cydonia-24B'],
      contentData: { formamorphKind: 'prompt', format: 2, appVersion: '3.10.0', preset: { name: 'Slow Burn' } }
    });
    expect(created.status).toBe(201);
    const id = created.body.data.id;
    const before = rowOf(id);
    const files = filesIn();

    const res = await edit(id, author, {
      thumbnail: OTHER_PNG,
      contentData: { formamorphKind: 'prompt', format: 2, appVersion: '3.10.0', preset: { name: 'x'.repeat(1100 * 1024) } }
    });

    expect(res.status).toBe(400);
    expect(rowOf(id)).toEqual(before);
    expect(filesIn()).toEqual(files);
  });
});

describe('a live edit whose content cannot move', () => {
  it('changes nothing and leaves no staged file', async () => {
    await setReview(false);
    const author = person('author');
    const id = (await publish(author, { name: 'Sedge Landing', markPicks: LIVE_PICKS })).body.data.id;
    const before = rowOf(id);
    const liveContent = liveContentPath(before);
    fs.unlinkSync(liveContent);
    fs.mkdirSync(liveContent);
    const pending = fs.readdirSync(paths.PENDING_DIR).sort();
    const thumbnails = fs.readdirSync(paths.THUMBNAILS_DIR).sort();

    try {
      await expect(ListingEdit.submit(id, author, {
        fields: { name: 'Redux' }, thumbnail: OTHER_PNG, contentData: contentFor('Redux'), markPicks: NEW_PICKS
      })).rejects.toMatchObject({ syscall: 'rename', dest: liveContent });

      expect(rowOf(id)).toEqual(before);
      expect(picksOf(id)).toEqual(LIVE_PICKS);
      expect(fs.existsSync(thumbnailPath(before.thumbnail_file))).toBe(true);
      expect(fs.readdirSync(paths.THUMBNAILS_DIR).sort()).toEqual(thumbnails);
      expect(fs.readdirSync(paths.PENDING_DIR).sort()).toEqual(pending);
    } finally {
      fs.rmdirSync(liveContent);
    }
  });

  it('through the update route answers 500 and leaves the listing and its files as they were', async () => {
    await setReview(false);
    const author = person('author');
    const id = (await publish(author, { name: 'Sedge Landing', markPicks: LIVE_PICKS })).body.data.id;
    const before = rowOf(id);
    const liveContent = liveContentPath(before);
    fs.unlinkSync(liveContent);
    fs.mkdirSync(liveContent);
    const files = filesIn();

    try {
      const res = await edit(id, author, {
        name: 'Redux', thumbnail: OTHER_PNG, contentData: contentFor('Redux'), markPicks: NEW_PICKS
      });

      expect(res.status).toBe(500);
      expect(rowOf(id)).toEqual(before);
      expect(picksOf(id)).toEqual(LIVE_PICKS);
      expect(filesIn()).toEqual(files);
    } finally {
      fs.rmdirSync(liveContent);
    }
  });
});

describe('a live edit whose content cannot be written', () => {
  it('answers 500 and leaves the listing and its files as they were', async () => {
    await setReview(false);
    const author = person('author');
    const id = (await publish(author, { name: 'Sedge Landing' })).body.data.id;
    const before = rowOf(id);
    const files = filesIn();
    const { writeFile } = fs.promises;
    let partial = null;
    // Stores half of the content, then fails as a full disk does.
    const write = vi.spyOn(fs.promises, 'writeFile').mockImplementation(async (file, data) => {
      if (!String(file).endsWith('.json')) return writeFile(file, data);
      await writeFile(file, data.slice(0, data.length / 2));
      partial = file;
      throw new Error('ENOSPC');
    });

    try {
      const res = await edit(id, author, { name: 'Redux', thumbnail: OTHER_PNG, contentData: contentFor('Redux') });

      expect(res.status).toBe(500);
      expect(path.dirname(partial)).toBe(paths.PENDING_DIR);
      expect(rowOf(id)).toEqual(before);
      expect(filesIn()).toEqual(files);
    } finally {
      write.mockRestore();
    }
  });
});

describe('a live edit to a listing deleted before the decision', () => {
  it('throws ListingGone and leaves no staged file', async () => {
    await setReview(false);
    const author = person('author');
    const id = (await publish(author, { name: 'Gone Soon' })).body.data.id;
    db.prepare('DELETE FROM worlds WHERE id = ?').run(id);
    const pending = fs.readdirSync(paths.PENDING_DIR).sort();

    await expect(ListingEdit.submit(id, author, { thumbnail: OTHER_PNG, contentData: contentFor('Gone') }))
      .rejects.toBeInstanceOf(ListingEdit.ListingGone);

    expect(fs.readdirSync(paths.PENDING_DIR).sort()).toEqual(pending);
  });
});

describe('an empty update', () => {
  it('by the author of a rejected listing still sends it back to the queue', async () => {
    await setReview(true);
    const author = person('author');
    const id = (await publish(author, { name: 'Sent Back' })).body.data.id;
    expect(rowOf(id).moderation_state).toBe('pending');
    expect((await reject(id, mod(), { days: 3 })).status).toBe(200);
    expect(rowOf(id).moderation_state).toBe('rejected');
    const revision = rowOf(id).revision;

    const res = await edit(id, author, {});

    expect(res.status).toBe(200);
    expect(rowOf(id).moderation_state).toBe('pending');
    expect(rowOf(id).revision).toBe(revision);
  });
});

describe('the spoiler, dependency and compatibility routes', () => {
  it('raise the Revision once for a changed dependency set only, and move the update date for nothing else', async () => {
    await setReview(false);
    const author = person('author');
    const other = person('other');
    const component = (await publish(other, { name: 'Marsh Warden', kind: 'entity' })).body.data.id;
    const world = (await publish(author, { name: 'Sedge Landing' })).body.data.id;
    const entity = (await publish(author, { name: 'Reed Scout', kind: 'entity' })).body.data.id;
    const start = rowOf(world);
    await new Promise((resolve) => setTimeout(resolve, 5));

    expect((await sideEdit('spoiler', world, author, { spoiler: true })).status).toBe(200);
    expect((await sideEdit('compatibility', entity, author, { worldIds: [world] })).status).toBe(200);
    expect(rowOf(world).revision).toBe(start.revision);
    expect(rowOf(world).updated_at).toBe(start.updated_at);
    expect(rowOf(entity).updated_at).toBe(rowOf(entity).created_at);

    const first = await sideEdit('dependencies', world, author, { sourceIds: [component] });
    expect(first.body.data.revision).toBe(start.revision + 1);
    const again = await sideEdit('dependencies', world, author, { sourceIds: [component] });
    expect(again.body.data.revision).toBe(start.revision + 1);
    expect(rowOf(world).revision).toBe(start.revision + 1);
  });

  it('run none of the update route’s after-effects: a rejected listing stays rejected', async () => {
    await setReview(true);
    const author = person('author');
    const id = (await publish(author, { name: 'Sent Back' })).body.data.id;
    expect((await reject(id, mod(), { days: 3 })).status).toBe(200);

    expect((await sideEdit('spoiler', id, author, { spoiler: true })).status).toBe(200);

    expect(rowOf(id).moderation_state).toBe('rejected');
  });

  it('drop an id that no longer names a listing, live and through approval', async () => {
    await setReview(false);
    const author = person('author');
    const kept = (await publish(person('other'), { name: 'Marsh Warden', kind: 'entity' })).body.data.id;
    const gone = (await publish(person('other'), { name: 'Lost Warden', kind: 'entity' })).body.data.id;
    const liveId = (await publish(author, { name: 'Sedge Landing' })).body.data.id;
    const heldId = (await publish(author, { name: 'Sedge Landing' })).body.data.id;
    await ListingEdit.submit(liveId, author, { dependencies: [kept] });
    await setReview(true);
    await ListingEdit.submit(heldId, author, { dependencies: [kept] });
    db.prepare('DELETE FROM worlds WHERE id = ?').run(gone);

    await ListingEdit.submit(liveId, author, { dependencies: [kept, gone] });
    await ListingEdit.submit(heldId, author, { dependencies: [kept, gone] });
    expect((await approve(heldId, mod())).status).toBe(200);

    expect(Dependency.sourceIdsFor(liveId)).toEqual([kept]);
    expect(Dependency.sourceIdsFor(heldId)).toEqual([kept]);
  });
});

/** What a player and the client can see of a listing; the update date and file names are excluded. */
const COLUMNS = ['name', 'description', 'tags', 'models', 'model_license', 'app_version', 'format', 'revision',
  'placeholder', 'visibility', 'spoiler'];
const snapshot = (id) => {
  const row = rowOf(id);
  return {
    row: Object.fromEntries(COLUMNS.map((name) => [name, row[name]])),
    picks: picksOf(id),
    heldPicks: picksOf(id, true),
    held: Boolean(heldOf(id)),
    dependencies: Dependency.sourceIdsFor(id),
    compatibility: Compatibility.worldIdsFor(id),
    changelog: db.prepare('SELECT title, body, entry_date FROM world_changelog WHERE world_id = ? ORDER BY title')
      .all(id),
    content: fs.readFileSync(liveContentPath(row), 'utf8'),
    thumbnail: fs.readFileSync(thumbnailPath(row.thumbnail_file)).toString('base64')
  };
};

const PARITY = [
  { name: 'fields', kind: 'world', body: { name: 'Sedge Landing Redux', description: 'Louder', tags: ['marsh', 'town'] }, raises: true },
  { name: 'a thumbnail only', kind: 'world', body: { thumbnail: OTHER_PNG }, raises: true },
  {
    name: 'a thumbnail over a stand-in', kind: 'entity', seed: { thumbnail: undefined }, body: { thumbnail: OTHER_PNG },
    raises: true, standIn: true
  },
  { name: 'content with mark picks', kind: 'world', body: { contentData: contentFor('Redux'), markPicks: NEW_PICKS }, raises: true },
  { name: 'visibility', kind: 'entity', body: { visibility: 'unlisted' }, raises: false },
  { name: 'required dependencies', kind: 'world', body: ({ component }) => ({ requiredDependencies: [component] }), raises: true },
  { name: 'compatibility', kind: 'entity', body: ({ world }) => ({ compatibleWorlds: [world] }), raises: false },
  {
    name: 'a mixed edit',
    kind: 'world',
    body: { name: 'Mixed', thumbnail: OTHER_PNG, contentData: contentFor('Mixed'), markPicks: NEW_PICKS },
    raises: true
  },
  { name: 'a value equal to the stored one', kind: 'world', body: { name: 'Sedge Landing' }, raises: true },
  // The three side-edit routes send one part each; the same table holds them to the same result.
  { name: 'the spoiler route', kind: 'world', path: 'spoiler', body: { spoiler: true }, raises: false },
  {
    name: 'the dependencies route', kind: 'world', path: 'dependencies',
    body: ({ component }) => ({ sourceIds: [component] }), raises: true
  },
  {
    name: 'the compatibility route', kind: 'entity', path: 'compatibility',
    body: ({ world }) => ({ worldIds: [world] }), raises: false
  },
  {
    name: 'a changelog create', kind: 'world', entry: true, status: 201, raises: false,
    send: (id, user) => addEntry(id, user, { title: 'Update 2', date: '2026-08-02' })
  },
  {
    name: 'a changelog edit', kind: 'world', entry: true, raises: false,
    send: (id, user) => editEntry(id, entryIdsOf(id)[0], user, { ...ENTRY, title: 'Update 1, revised' })
  },
  {
    name: 'a changelog delete', kind: 'world', entry: true, raises: false,
    send: (id, user) => deleteEntry(id, entryIdsOf(id)[0], user)
  }
];

const sideEdit = (path, id, user, body) =>
  request(app).put(`/api/worlds/${id}/${path}`).set(authHeader(user)).send(body);

describe('the same edit, live and through approval', () => {
  it.each(PARITY)('writes the same listing for $name', async ({
    kind, seed: over = {}, body: bodyFor, path: route, send: sendFor, entry = false, status = 200, raises,
    standIn = false
  }) => {
    await setReview(false);
    const author = person('author');
    const other = person('other');
    const linked = {
      component: (await publish(other, { name: 'Marsh Warden', kind: 'entity' })).body.data.id,
      world: (await publish(other, { name: 'Far Shore' })).body.data.id
    };
    const body = typeof bodyFor === 'function' ? bodyFor(linked) : bodyFor;
    const seed = { name: 'Sedge Landing', kind, ...(kind === 'world' ? { markPicks: LIVE_PICKS } : {}), ...over };
    const liveId = (await publish(author, seed)).body.data.id;
    const heldId = (await publish(author, seed)).body.data.id;
    if (entry) {
      for (const id of [liveId, heldId]) expect((await addEntry(id, author)).status).toBe(201);
    }
    const send = sendFor || ((id, user) => (route ? sideEdit(route, id, user, body) : edit(id, user, body)));
    const start = snapshot(liveId);
    expect(snapshot(heldId)).toEqual(start);

    expect((await send(liveId, author)).status).toBe(status);
    await setReview(true);
    expect((await send(heldId, author)).status).toBe(status);
    const waiting = snapshot(heldId);
    expect(waiting.held).toBe(true);
    expect({ ...waiting, held: false, heldPicks: [] }).toEqual(start);
    expect((await approve(heldId, mod())).status).toBe(200);

    const live = snapshot(liveId);
    expect(snapshot(heldId)).toEqual(live);
    expect(live.row.revision).toBe(start.row.revision + (raises ? 1 : 0));
    expect([start.row.placeholder, live.row.placeholder]).toEqual(standIn ? [1, 0] : [0, 0]);
    expect(live).not.toEqual(start);
  });
});

describe('a changelog edit through Submit', () => {
  /** An approved listing with one approved entry; `held` turns review on so the author's edits wait. */
  const seedEntry = async (held) => {
    await setReview(false);
    const author = person('author');
    const id = (await publish(author, { name: 'Sedge Landing' })).body.data.id;
    const entryId = (await addEntry(id, author)).body.data.id;
    await setReview(held);
    return { author, id, entryId };
  };
  const BAD_BODY = { title: '', body: '', date: 'yesterday' };

  it.each([['live', false], ['held', true]])('answers 404 before the body check for a missing entry, %s', async (_, held) => {
    const { author, id, entryId } = await seedEntry(held);

    expect((await editEntry(id, 'no-such-entry', author, BAD_BODY)).status).toBe(404);
    expect((await editEntry(id, entryId, author, BAD_BODY)).status).toBe(400);
    expect((await deleteEntry(id, entryId, author)).status).toBe(200);
    expect((await editEntry(id, entryId, author, BAD_BODY)).status).toBe(404);
    expect(Boolean(heldOf(id))).toBe(held);
  });

  it.each([['live', false], ['held then approved', true]])('leaves the Revision and the update date, %s', async (_, held) => {
    const { author, id, entryId } = await seedEntry(held);
    const past = '2020-01-01T00:00:00.000Z';
    db.prepare('UPDATE worlds SET updated_at = ? WHERE id = ?').run(past, id);
    const revision = rowOf(id).revision;

    const created = await addEntry(id, author, { title: 'Update 2' });
    expect(created.status).toBe(201);
    expect((await editEntry(id, entryId, author, { ...ENTRY, title: 'Update 1, revised' })).status).toBe(200);
    expect((await deleteEntry(id, created.body.data.id, author)).status).toBe(200);
    const kept = await addEntry(id, author, { title: 'Update 3' });
    if (held) expect((await approve(id, mod())).status).toBe(200);

    expect([rowOf(id).revision, rowOf(id).updated_at]).toEqual([revision, past]);
    expect(entryIdsOf(id).sort()).toEqual([entryId, kept.body.data.id].sort());
  });
});
