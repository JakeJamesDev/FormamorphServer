import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { app, request, db, paths } from './context.js';
import { createUser, authHeader, worldPayload } from './helpers.js';

const require = createRequire(import.meta.url);
const ListingEdit = require('../src/models/ListingEdit');
const MarkPicks = require('../src/models/MarkPicks');

/**
 * The Listing edit module's approval. File failures enter at the module's interface, on the real storage
 * directories: a directory at the live content name makes the content move fail after the thumbnail moved.
 */

const tag = () => Math.random().toString(16).slice(2, 8);
const admin = () => createUser({ username: `admin-${tag()}`, accountType: 'admin' });

const setReview = (value) =>
  request(app).put('/api/settings/listing_review').set(authHeader(admin())).send({ value });

const OTHER_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const rowOf = (id) => db.prepare('SELECT * FROM worlds WHERE id = ?').get(id);
const heldOf = (id) => db.prepare('SELECT * FROM pending_updates WHERE world_id = ?').get(id);
const pendingPath = (name) => path.join(paths.PENDING_DIR, name);
const thumbnailPath = (name) => path.join(paths.THUMBNAILS_DIR, name);

const LIVE_PICKS = [{ entityId: 'e1', mediaId: 'start' }];
const HELD_PICKS = [{ entityId: 'e1', mediaId: 'alt' }];
const picksOf = (id, held) => MarkPicks.get(id, { held });

/** An approved world with mark picks, and a held edit to its name, thumbnail, content and picks. */
const seedUpdate = async () => {
  await setReview(false);
  const author = createUser({ username: `author-${tag()}` });
  const published = await request(app).post('/api/worlds').set(authHeader(author))
    .send(worldPayload({ name: 'Sedge Landing', markPicks: LIVE_PICKS }));
  expect(published.status).toBe(201);
  const id = published.body.data.id;

  await setReview(true);
  const held = await request(app).put(`/api/worlds/${id}`).set(authHeader(author)).send({
    name: 'Sedge Landing Redux',
    thumbnail: OTHER_PNG,
    contentData: { worldOverview: { name: 'Sedge Landing Redux' }, stats: [], locations: [], entities: [], traits: [], statUpdates: [] },
    markPicks: HELD_PICKS
  });
  expect(held.status).toBe(200);
  return id;
};

describe('two approvals of one Pending update at the same time', () => {
  it('apply it once', async () => {
    const id = await seedUpdate();
    const before = rowOf(id);
    const approve = (user) => request(app).post(`/api/reviews/${id}/approve`).set(authHeader(user));

    const answers = await Promise.all([approve(admin()), approve(admin())]);

    expect(answers.map((res) => res.status).sort()).toEqual([200, 409]);
    expect(rowOf(id).revision).toBe(before.revision + 1);
    expect(rowOf(id).name).toBe('Sedge Landing Redux');
  });
});

describe('an approval whose content cannot move', () => {
  it('changes nothing, keeps the Pending update, and applies once the cause is gone', async () => {
    const id = await seedUpdate();
    const before = rowOf(id);
    const update = heldOf(id);
    expect(picksOf(id, false)).toEqual(LIVE_PICKS);
    expect(picksOf(id, true)).toEqual(HELD_PICKS);
    const liveContent = path.join(paths.WORLDS_DIR, before.content_file);
    fs.unlinkSync(liveContent);
    fs.mkdirSync(liveContent);

    await expect(ListingEdit.approve(id)).rejects.toThrow();

    expect(rowOf(id)).toEqual(before);
    expect(heldOf(id)).toEqual(update);
    expect(picksOf(id, false)).toEqual(LIVE_PICKS);
    expect(picksOf(id, true)).toEqual(HELD_PICKS);
    expect(fs.existsSync(thumbnailPath(before.thumbnail_file))).toBe(true);
    expect(fs.existsSync(thumbnailPath(update.thumbnail_file))).toBe(false);
    expect(fs.existsSync(pendingPath(update.thumbnail_file))).toBe(true);
    expect(fs.existsSync(pendingPath(update.content_file))).toBe(true);

    fs.rmdirSync(liveContent);
    const after = await ListingEdit.approve(id);

    expect(after.name).toBe('Sedge Landing Redux');
    expect(after.revision).toBe(before.revision + 1);
    expect(after.thumbnail_file).toBe(update.thumbnail_file);
    expect(heldOf(id)).toBeUndefined();
    expect(picksOf(id, false)).toEqual(HELD_PICKS);
    expect(picksOf(id, true)).toEqual([]);
    expect(fs.existsSync(thumbnailPath(update.thumbnail_file))).toBe(true);
    expect(fs.existsSync(thumbnailPath(before.thumbnail_file))).toBe(false);
    expect(JSON.parse(fs.readFileSync(liveContent, 'utf8')).worldOverview.name).toBe('Sedge Landing Redux');
  });
});
