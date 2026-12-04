import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { app, request, db, paths } from './context.js';
import { createUser, authHeader, worldPayload } from './helpers.js';

const require = createRequire(import.meta.url);
const { REVIEW_CAP_BYTES, REVIEW_CAP_MB } = require('../src/config/publishLimit');

/**
 * The review cap. Held files of real size go on disk for seeded pending rows; no test uploads 500 MB.
 */

const MB = 1024 * 1024;
// Not JSON, so a 400 can only come from the parser.
const BROKEN = '{"name": ';

const admin = () => createUser({ accountType: 'admin' });
const mod = () => createUser({ accountType: 'mod' });

const setReview = (value) =>
  request(app).put('/api/settings/listing_review').set(authHeader(admin())).send({ value });
const trust = (user) => request(app).put(`/api/users/${user.id}/trust`).set(authHeader(admin()));
const reject = (id) => request(app).post(`/api/reviews/${id}/reject`).set(authHeader(mod())).send({});

const padded = (bytes, over = {}) => worldPayload({ padding: 'x'.repeat(bytes), ...over });
const publish = (user, body = worldPayload()) => request(app).post('/api/worlds').set(authHeader(user)).send(body);
const edit = (user, id, body) => request(app).put(`/api/worlds/${id}`).set(authHeader(user)).send(body);

/** A publish with no Content-Length: superagent streams a written body as chunks. */
const publishUndeclared = async (user, body = worldPayload()) => {
  const req = request(app).post('/api/worlds').set(authHeader(user)).set('Content-Type', 'application/json');
  req.write(JSON.stringify(body));
  return req;
};

const rowOf = (id) => db.prepare('SELECT content_file, thumbnail_file, moderation_state FROM worlds WHERE id = ?').get(id);
const updateOf = (id) => db.prepare('SELECT content_file FROM pending_updates WHERE world_id = ?').get(id);
const sizeOf = (file) => fs.statSync(file).size;
const listingContent = (id) => path.join(paths.WORLDS_DIR, path.basename(rowOf(id).content_file));
const listingThumbnail = (id) => path.join(paths.THUMBNAILS_DIR, path.basename(rowOf(id).thumbnail_file));

/** A Pending listing whose content file holds `bytes` on disk. */
const pendingListing = async (author, bytes, over = {}) => {
  const res = await publish(author, worldPayload(over));
  expect(res.status).toBe(201);
  const { id } = res.body.data;
  expect(rowOf(id).moderation_state).toBe('pending');
  fs.truncateSync(listingContent(id), bytes);
  return id;
};

/** An approved listing with a Pending update whose content file holds `bytes` on disk. */
const pendingUpdate = async (author, bytes) => {
  await setReview(false);
  const id = (await publish(author)).body.data.id;
  await setReview(true);
  expect((await edit(author, id, { contentData: worldPayload().contentData })).status).toBe(200);
  fs.truncateSync(path.join(paths.PENDING_DIR, updateOf(id).content_file), bytes);
  return id;
};

const storedFiles = () => [paths.WORLDS_DIR, paths.THUMBNAILS_DIR, paths.PENDING_DIR]
  .flatMap((dir) => fs.readdirSync(dir).map((name) => path.join(dir, name)))
  .sort();

const expectFull = (res) => {
  expect(res.status).toBe(429);
  expect(res.body).toEqual(expect.objectContaining({ code: 'REVIEW_FULL', params: { capMb: REVIEW_CAP_MB } }));
};

beforeEach(async () => {
  expect((await setReview(true)).status).toBe(200);
});

describe('held bytes and the declared length', () => {
  it('passes a publish that brings the total to the cap exactly, and refuses one byte more', async () => {
    const author = createUser();
    const id = await pendingListing(author, 0);
    const body = worldPayload({ name: 'Exact' });
    const declared = Buffer.byteLength(JSON.stringify(body));
    fs.truncateSync(listingContent(id), REVIEW_CAP_BYTES - declared - sizeOf(listingThumbnail(id)) + 1);

    expectFull(await publish(author, body));

    fs.truncateSync(listingContent(id), REVIEW_CAP_BYTES - declared - sizeOf(listingThumbnail(id)));
    expect((await publish(author, body)).status).toBe(201);
  });

  it('counts a Pending listing\'s thumbnail file', async () => {
    const author = createUser();
    const id = await pendingListing(author, 0);
    fs.truncateSync(listingThumbnail(id), REVIEW_CAP_BYTES - MB);

    expectFull(await publish(author, padded(2 * MB)));
  });

  it('counts a Pending update\'s files', async () => {
    const author = createUser();
    await pendingUpdate(author, REVIEW_CAP_BYTES - MB);

    expectFull(await publish(author, padded(2 * MB)));
  });

  it('counts a missing held file as nothing', async () => {
    const author = createUser();
    const id = await pendingListing(author, REVIEW_CAP_BYTES - MB);
    fs.rmSync(listingContent(id));

    expect((await publish(author, padded(2 * MB))).status).toBe(201);
  });

  it('counts an author\'s first held edit to an approved listing', async () => {
    const author = createUser();
    await setReview(false);
    const id = (await publish(author)).body.data.id;
    await setReview(true);
    await pendingListing(author, REVIEW_CAP_BYTES - MB);

    expectFull(await edit(author, id, padded(2 * MB, { name: 'Fixed' })));
  });

  it('counts only the account\'s own work', async () => {
    await pendingListing(createUser(), REVIEW_CAP_BYTES - MB);

    expect((await publish(createUser(), padded(2 * MB))).status).toBe(201);
  });

  it('refuses before the parse, and writes nothing', async () => {
    const author = createUser();
    await pendingListing(author, REVIEW_CAP_BYTES - MB);
    const before = storedFiles();

    expectFull(await publish(author, padded(2 * MB)));
    expectFull(await request(app).post('/api/worlds').set(authHeader(author))
      .set('Content-Type', 'application/json').send(BROKEN.padEnd(2 * MB)));

    expect(storedFiles()).toEqual(before);
  });

  it('counts a request with no declared length as the parser limit of 120 MB', async () => {
    const author = createUser();
    await pendingListing(author, REVIEW_CAP_BYTES - 100 * MB);

    expectFull(await publishUndeclared(author));
    expect((await publish(author)).status).toBe(201);
  });

  it('passes a world whose six required dictionaries each wait in review', async () => {
    const author = createUser();
    for (let i = 0; i < 6; i += 1) {
      await pendingListing(author, 5 * MB, { name: `Lorebook ${i}`, kind: 'dictionary' });
    }

    const res = await publishUndeclared(author);

    expect(res.status).toBe(201);
    expect(rowOf(res.body.data.id).moderation_state).toBe('pending');
  });
});

describe('an edit that replaces held files', () => {
  it('subtracts what a Pending listing holds from an edit to it', async () => {
    const author = createUser();
    const id = await pendingListing(author, REVIEW_CAP_BYTES - MB);

    expect((await edit(author, id, padded(2 * MB, { name: 'Fixed' }))).status).toBe(200);
  });

  it('counts an edit to a Pending listing with the review setting off', async () => {
    const author = createUser();
    const id = await pendingListing(author, 0);
    await pendingListing(author, REVIEW_CAP_BYTES - MB);
    await setReview(false);

    expectFull(await edit(author, id, padded(2 * MB, { name: 'Fixed' })));
    expect((await publish(author, padded(2 * MB))).status).toBe(201);
  });

  it('subtracts what a Pending update holds from an edit that joins it', async () => {
    const author = createUser();
    const id = await pendingUpdate(author, REVIEW_CAP_BYTES - MB);

    expect((await edit(author, id, padded(2 * MB, { name: 'Fixed' }))).status).toBe(200);
  });

  it('counts a Trusted author\'s edit that joins a waiting update', async () => {
    const author = createUser();
    const id = await pendingUpdate(author, 0);
    await pendingListing(author, REVIEW_CAP_BYTES - MB);
    await trust(author);

    expectFull(await edit(author, id, padded(2 * MB, { name: 'Fixed' })));
  });
});

describe('rejected listings and Resubmissions', () => {
  it('does not count a rejected listing', async () => {
    const author = createUser();
    const id = await pendingListing(author, REVIEW_CAP_BYTES - MB);
    expect((await reject(id)).status).toBe(200);

    expect((await publish(author, padded(2 * MB))).status).toBe(201);
  });

  it('passes a Resubmission of a large rejected listing when the account is under the cap without it', async () => {
    const author = createUser();
    const id = await pendingListing(author, 300 * MB);
    expect((await reject(id)).status).toBe(200);
    await pendingListing(author, 300 * MB);

    const res = await edit(author, id, padded(2 * MB, { name: 'Fixed' }));

    expect(res.status).toBe(200);
    expect(rowOf(id).moderation_state).toBe('pending');
  });

  it('refuses a Resubmission whose declared length passes the room left', async () => {
    const author = createUser();
    const id = await pendingListing(author, 0);
    expect((await reject(id)).status).toBe(200);
    await pendingListing(author, REVIEW_CAP_BYTES - MB);

    expectFull(await edit(author, id, padded(2 * MB, { name: 'Fixed' })));
  });

  it('counts a Trusted author\'s Resubmission', async () => {
    const author = createUser();
    const id = await pendingListing(author, 0);
    expect((await reject(id)).status).toBe(200);
    await pendingListing(author, REVIEW_CAP_BYTES - MB);
    await trust(author);

    expectFull(await edit(author, id, padded(2 * MB, { name: 'Fixed' })));
  });
});

describe('submissions that never wait', () => {
  it('never counts a Trusted author\'s publish, which is approved at once', async () => {
    const author = createUser();
    await pendingListing(author, REVIEW_CAP_BYTES - MB);
    await trust(author);

    expect((await publish(author, padded(2 * MB))).status).toBe(201);
  });

  it('never counts a publish, or an edit to an approved listing, with the review setting off', async () => {
    const author = createUser();
    await pendingListing(author, REVIEW_CAP_BYTES - MB);
    await setReview(false);

    const res = await publish(author, padded(2 * MB));
    expect(res.status).toBe(201);
    expect((await edit(author, res.body.data.id, padded(2 * MB, { name: 'Fixed' }))).status).toBe(200);
  });

  it('never refuses staff', async () => {
    const author = createUser();
    const id = await pendingListing(author, 0);
    await pendingListing(author, REVIEW_CAP_BYTES - MB);
    db.prepare("UPDATE users SET account_type = 'mod' WHERE id = ?").run(author.id);

    expect((await edit(author, id, padded(2 * MB, { name: 'Fixed' }))).status).toBe(200);
    expect((await publish(author, padded(2 * MB))).status).toBe(201);
  });
});
