import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';
import fs from 'fs';
import path from 'path';
import { app, request, paths } from './context.js';
import { createUser, authHeader, worldPayload, TINY_PNG } from './helpers.js';

const require = createRequire(import.meta.url);
const { getThumbnailBase64 } = require('../src/utils/fileStorage');

/**
 * Characterization tests: these pin how worlds behave *today*, before `kind` exists. Their job is to fail
 * if adding entity/dictionary support changes anything about worlds — which is the guarantee the live
 * server's operator needs.
 */

const create = (user, overrides) =>
  request(app).post('/api/worlds').set(authHeader(user)).send(worldPayload(overrides));

describe('GET /api/worlds', () => {
  it('returns an empty, well-formed page when nothing is published', async () => {
    const res = await request(app).get('/api/worlds');
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toEqual([]);
    expect(res.body.total).toBe(0);
  });

  it('lists published worlds with their author', async () => {
    const user = createUser({ username: 'author-1' });
    await create(user, { name: 'Sedge Landing' });

    const res = await request(app).get('/api/worlds');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect(res.body.data[0].name).toBe('Sedge Landing');
    // getAll reshapes the joined `author_username` into a nested author and drops the flat column.
    expect(res.body.data[0].author.username).toBe('author-1');
    expect(res.body.data[0].author_username).toBeUndefined();
  });

  it('paginates', async () => {
    const user = createUser();
    for (const name of ['A', 'B', 'C']) await create(user, { name });

    const res = await request(app).get('/api/worlds?page=1&limit=2');
    expect(res.body.data).toHaveLength(2);
    expect(res.body.count).toBe(2);
    expect(res.body.total).toBe(3);

    const page2 = await request(app).get('/api/worlds?page=2&limit=2');
    expect(page2.body.data).toHaveLength(1);
  });

  it('searches by name', async () => {
    const user = createUser();
    await create(user, { name: 'Goblin Caves' });
    await create(user, { name: 'Sedge Landing' });

    const res = await request(app).get('/api/worlds?search=goblin');
    expect(res.body.data.map((w) => w.name)).toEqual(['Goblin Caves']);
  });

  it('searches by author when asked', async () => {
    const mine = createUser({ username: 'alice' });
    const theirs = createUser({ username: 'bob' });
    await create(mine, { name: 'Alice World' });
    await create(theirs, { name: 'Bob World' });

    const res = await request(app).get('/api/worlds?search=alice&searchByAuthor=true');
    expect(res.body.data.map((w) => w.name)).toEqual(['Alice World']);
  });

  it('never exposes preview_data in the list', async () => {
    const user = createUser();
    await create(user, { name: 'Heavy' });

    const res = await request(app).get('/api/worlds');
    expect(res.body.data[0].preview_data).toBeUndefined();
  });
});

describe('the retired preview field', () => {
  // The column is gone and the client that still sends it deploys days later, so both halves are pinned:
  // a body without the field publishes, and a body with it publishes too and leaves no trace of it.
  it('publishes without it, and the listing reads back whole', async () => {
    const user = createUser({ username: 'no-preview' });
    const created = await create(user, { name: 'Lean Publish', description: 'Sent without the field' });

    expect(created.status).toBe(201);

    const detail = await request(app).get(`/api/worlds/${created.body.data.id}`);
    expect(detail.body.data.name).toBe('Lean Publish');
    expect(detail.body.data.description).toBe('Sent without the field');
    expect(detail.body.data.thumbnailUrl).toMatch(/^\/api\/thumbnails\//);

    const thumbnail = await request(app).get(detail.body.data.thumbnailUrl);
    expect(thumbnail.status).toBe(200);
  });

  it('accepts a publish that still sends it, and keeps no trace of it', async () => {
    const user = createUser({ username: 'old-client' });
    const created = await create(user, {
      name: 'Old Client Publish',
      previewData: { name: 'Old Client Publish', thumbnail: TINY_PNG }
    });

    expect(created.status).toBe(201);
    expect(created.body.data.preview_data).toBeUndefined();
    expect(created.body.data.previewData).toBeUndefined();

    const list = await request(app).get('/api/worlds');
    const listed = list.body.data.find((world) => world.name === 'Old Client Publish');
    expect(listed.preview_data).toBeUndefined();
    expect(listed.previewData).toBeUndefined();

    const detail = await request(app).get(`/api/worlds/${created.body.data.id}`);
    expect(detail.body.data.preview_data).toBeUndefined();
    expect(detail.body.data.previewData).toBeUndefined();
  });

  it('accepts an update that still sends it, and changes only what the update names', async () => {
    const user = createUser({ username: 'old-client-edit' });
    const created = await create(user, { name: 'Before', description: 'Original wording' });

    const res = await request(app)
      .put(`/api/worlds/${created.body.data.id}`)
      .set(authHeader(user))
      .send({ name: 'After', previewData: { name: 'After', thumbnail: TINY_PNG } });

    expect(res.status).toBe(200);

    const detail = await request(app).get(`/api/worlds/${created.body.data.id}`);
    expect(detail.body.data.name).toBe('After');
    expect(detail.body.data.description).toBe('Original wording');
    expect(detail.body.data.preview_data).toBeUndefined();
    expect(detail.body.data.previewData).toBeUndefined();
  });

  it('accepts an update that sends nothing but it, and leaves the listing alone', async () => {
    // The old client's thinnest edit: the field was the only thing it changed. Nothing is left to write,
    // so the update has to be a no-op rather than an error or an empty write.
    const user = createUser({ username: 'old-client-only' });
    const created = await create(user, { name: 'Untouched', description: 'Still the original' });

    const res = await request(app)
      .put(`/api/worlds/${created.body.data.id}`)
      .set(authHeader(user))
      .send({ previewData: { name: 'Untouched', thumbnail: TINY_PNG } });

    expect(res.status).toBe(200);

    const detail = await request(app).get(`/api/worlds/${created.body.data.id}`);
    expect(detail.body.data.name).toBe('Untouched');
    expect(detail.body.data.description).toBe('Still the original');
    expect(detail.body.data.preview_data).toBeUndefined();
    expect(detail.body.data.previewData).toBeUndefined();
  });
});

describe('POST /api/worlds', () => {
  it('rejects an unauthenticated create', async () => {
    const res = await request(app).post('/api/worlds').send(worldPayload());
    expect(res.status).toBe(401);
  });

  it('creates a world for an authenticated author', async () => {
    const user = createUser();
    const res = await create(user, { name: 'Fresh World' });

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data.name).toBe('Fresh World');
    expect(res.body.data.id).toEqual(expect.any(String));
  });

  it('stores content retrievable via the content endpoint', async () => {
    const user = createUser();
    const created = await create(user, { name: 'With Content' });

    const res = await request(app).get(`/api/worlds/${created.body.data.id}/content`);
    expect(res.status).toBe(200);
    // The endpoint returns the world record with the file's payload nested under `contentData`.
    expect(res.body.data.contentData.worldOverview.name).toBe('With Content');
  });

  it('serves the uploaded thumbnail', async () => {
    const user = createUser();
    const created = await create(user, { name: 'Thumbed' });

    const detail = await request(app).get(`/api/worlds/${created.body.data.id}`);
    const res = await request(app).get(detail.body.data.thumbnailUrl);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('image');
  });

  it.each([
    ['name', { name: '' }],
    ['description', { description: '' }],
    ['thumbnail', { thumbnail: '' }],
    ['contentData', { contentData: '' }],
  ])('rejects a create missing %s', async (_field, override) => {
    const user = createUser();
    const res = await create(user, override);
    expect(res.status).toBe(400);
  });

  it('rejects a name over 100 characters', async () => {
    const user = createUser();
    const res = await create(user, { name: 'x'.repeat(101) });
    expect(res.status).toBe(400);
  });

  it('rejects a thumbnail that is not a real image data-URI', async () => {
    const user = createUser();
    const res = await create(user, { thumbnail: 'not-an-image' });
    expect(res.status).toBe(400);
  });

  it('refuses a subtype that only names something every object inherits', async () => {
    // A plain-object allowlist finds `constructor` on the prototype and stores a file no route can serve.
    const user = createUser();
    const res = await create(user, { thumbnail: 'data:image/constructor;base64,AAAA' });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Unsupported thumbnail type/);
    expect(fs.readdirSync(paths.THUMBNAILS_DIR).some((f) => f.includes('native code'))).toBe(false);
  });
});

describe('PUT /api/worlds/:id thumbnail', () => {
  it('keeps the old thumbnail when the update sends one the server refuses', async () => {
    const user = createUser();
    const created = await create(user, { name: 'Keeps its art' });
    const id = created.body.data.id;
    const { thumbnailUrl } = (await request(app).get(`/api/worlds/${id}`)).body.data;

    const res = await request(app)
      .put(`/api/worlds/${id}`)
      .set(authHeader(user))
      .send({ thumbnail: 'data:image/bmp;base64,AAAA' });

    expect(res.status).toBe(400);
    expect((await request(app).get(`/api/worlds/${id}`)).body.data.thumbnailUrl).toBe(thumbnailUrl);
    expect((await request(app).get(thumbnailUrl)).status).toBe(200);
  });

  it('removes the old thumbnail once the new one is stored', async () => {
    const user = createUser();
    const created = await create(user, { name: 'New art' });
    const id = created.body.data.id;
    const { thumbnailUrl: before } = (await request(app).get(`/api/worlds/${id}`)).body.data;

    const res = await request(app).put(`/api/worlds/${id}`).set(authHeader(user)).send({ thumbnail: TINY_PNG });

    expect(res.status).toBe(200);
    expect(res.body.data.thumbnailUrl).not.toBe(before);
    expect((await request(app).get(res.body.data.thumbnailUrl)).status).toBe(200);
    expect((await request(app).get(before)).status).toBe(404);
  });
});

describe('GET /api/worlds/:id', () => {
  it('404s an unknown id', async () => {
    const res = await request(app).get('/api/worlds/does-not-exist');
    expect(res.status).toBe(404);
  });

  it('returns the world with its author', async () => {
    const user = createUser({ username: 'carol' });
    const created = await create(user, { name: 'Detailed' });

    const res = await request(app).get(`/api/worlds/${created.body.data.id}`);
    expect(res.status).toBe(200);
    expect(res.body.data.name).toBe('Detailed');
    expect(res.body.data.author.username).toBe('carol');
  });
});

describe('ownership', () => {
  it('lets the author update their own world', async () => {
    const user = createUser();
    const created = await create(user, { name: 'Mine' });

    const res = await request(app)
      .put(`/api/worlds/${created.body.data.id}`)
      .set(authHeader(user))
      .send({ name: 'Mine, renamed' });

    expect(res.status).toBe(200);
    expect(res.body.data.name).toBe('Mine, renamed');
  });

  it("refuses to let one user update another's world", async () => {
    const owner = createUser({ username: 'owner' });
    const stranger = createUser({ username: 'stranger' });
    const created = await create(owner, { name: 'Not Yours' });

    const res = await request(app)
      .put(`/api/worlds/${created.body.data.id}`)
      .set(authHeader(stranger))
      .send({ name: 'Hijacked' });

    expect(res.status).toBe(403);
  });

  it("refuses to let one user delete another's world", async () => {
    const owner = createUser({ username: 'owner2' });
    const stranger = createUser({ username: 'stranger2' });
    const created = await create(owner, { name: 'Also Not Yours' });

    const res = await request(app)
      .delete(`/api/worlds/${created.body.data.id}`)
      .set(authHeader(stranger));

    expect(res.status).toBe(403);
  });

  it('lets an admin update anyone’s world', async () => {
    const owner = createUser({ username: 'owner3' });
    const admin = createUser({ username: 'admin1', accountType: 'admin' });
    const created = await create(owner, { name: 'Moderated' });

    const res = await request(app)
      .put(`/api/worlds/${created.body.data.id}`)
      .set(authHeader(admin))
      .send({ name: 'Moderated by admin' });

    expect(res.status).toBe(200);
  });

  it('lets the author delete their own world', async () => {
    const user = createUser();
    const created = await create(user, { name: 'Doomed' });

    const del = await request(app).delete(`/api/worlds/${created.body.data.id}`).set(authHeader(user));
    expect(del.status).toBe(200);

    const gone = await request(app).get(`/api/worlds/${created.body.data.id}`);
    expect(gone.status).toBe(404);
  });
});

describe('comments', () => {
  it('rejects an unauthenticated comment', async () => {
    const user = createUser();
    const created = await create(user, { name: 'Commentable' });

    const res = await request(app)
      .post(`/api/worlds/${created.body.data.id}/comments`)
      .send({ content: 'nice' });

    expect(res.status).toBe(401);
  });

  it('accepts a comment and lists it back', async () => {
    const user = createUser({ username: 'commenter' });
    const created = await create(user, { name: 'Commentable 2' });

    const post = await request(app)
      .post(`/api/worlds/${created.body.data.id}/comments`)
      .set(authHeader(user))
      .send({ content: 'nice world' });
    expect(post.status).toBe(201);

    const list = await request(app).get(`/api/worlds/${created.body.data.id}/comments`);
    expect(list.status).toBe(200);
    expect(list.body.data[0].content).toBe('nice world');
  });

  it('rejects a comment over 4000 characters', async () => {
    const user = createUser();
    const created = await create(user, { name: 'Commentable 3' });

    const res = await request(app)
      .post(`/api/worlds/${created.body.data.id}/comments`)
      .set(authHeader(user))
      .send({ content: 'x'.repeat(4001) });

    expect(res.status).toBe(400);
  });
});

describe('spoiler flag', () => {
  it('defaults to false and can be set by the author', async () => {
    const user = createUser();
    const created = await create(user, { name: 'Spoilery' });
    expect(created.body.data.spoiler).toBeFalsy();

    const res = await request(app)
      .put(`/api/worlds/${created.body.data.id}/spoiler`)
      .set(authHeader(user))
      .send({ spoiler: true });
    expect(res.status).toBe(200);

    const detail = await request(app).get(`/api/worlds/${created.body.data.id}`);
    expect(detail.body.data.spoiler).toBe(true);
  });

  it('rejects a non-boolean spoiler value', async () => {
    const user = createUser();
    const created = await create(user, { name: 'Spoilery 2' });

    const res = await request(app)
      .put(`/api/worlds/${created.body.data.id}/spoiler`)
      .set(authHeader(user))
      .send({ spoiler: 'yes' });

    expect(res.status).toBe(400);
  });
});

describe('thumbnails route', () => {
  it('404s a missing thumbnail', async () => {
    const res = await request(app).get('/api/thumbnails/nope.png');
    expect(res.status).toBe(404);
  });

  it('refuses to traverse out of the thumbnails directory', async () => {
    const res = await request(app).get('/api/thumbnails/..%2F..%2Fpackage.json');
    expect(res.status).toBe(404);
  });

  it('accepts every allowed image type', async () => {
    const user = createUser();
    const webp = TINY_PNG.replace('image/png', 'image/webp');
    const res = await create(user, { name: 'Webp', thumbnail: webp });
    expect(res.status).toBe(201);
  });

  it('refuses an extension nothing is ever written as', async () => {
    // Real files planted, so this isolates the extension allowlist from the existence check.
    for (const name of ['planted.svg', 'planted-no-extension']) {
      fs.writeFileSync(path.join(paths.THUMBNAILS_DIR, name), '<svg/>');
    }

    try {
      expect((await request(app).get('/api/thumbnails/planted.svg')).status).toBe(404);
      expect((await request(app).get('/api/thumbnails/planted-no-extension')).status).toBe(404);
    } finally {
      for (const name of ['planted.svg', 'planted-no-extension']) {
        fs.unlinkSync(path.join(paths.THUMBNAILS_DIR, name));
      }
    }
  });

  it('serves a stored .avif, though an upload may not be one', async () => {
    const planted = path.join(paths.THUMBNAILS_DIR, 'planted.avif');
    fs.writeFileSync(planted, 'avif-bytes');

    try {
      const res = await request(app).get('/api/thumbnails/planted.avif');
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toBe('image/avif');
      await expect(getThumbnailBase64('planted.avif')).resolves.toMatch(/^data:image\/avif;base64,/);
    } finally {
      fs.unlinkSync(planted);
    }

    const upload = await create(createUser(), { name: 'Avif', thumbnail: TINY_PNG.replace('image/png', 'image/avif') });
    expect(upload.status).toBe(400);
  });

  it('stores a .jpg upload as .jpeg, so .jpg itself is never served', async () => {
    const user = createUser();
    const created = await create(user, { name: 'Jpg', thumbnail: TINY_PNG.replace('image/png', 'image/jpg') });
    const detail = await request(app).get(`/api/worlds/${created.body.data.id}`);

    expect(detail.body.data.thumbnailUrl).toMatch(/\.jpeg$/);

    // The old route served a planted .jpg via its jpeg default; nothing is stored as .jpg, so it is a miss.
    const planted = path.join(paths.THUMBNAILS_DIR, 'planted.jpg');
    fs.writeFileSync(planted, 'jpeg-bytes');
    try {
      expect((await request(app).get('/api/thumbnails/planted.jpg')).status).toBe(404);
    } finally {
      fs.unlinkSync(planted);
    }
  });

  it('still reads a listing whose thumbnail file went missing', async () => {
    // A row can outlive its file; the listing answers with no art rather than failing whole.
    const user = createUser();
    const created = await create(user, { name: 'Lost Art' });
    const detail = await request(app).get(`/api/worlds/${created.body.data.id}`);
    fs.unlinkSync(path.join(paths.THUMBNAILS_DIR, path.basename(detail.body.data.thumbnailUrl)));

    const res = await request(app).get(`/api/worlds/${created.body.data.id}`);

    expect(res.status).toBe(200);
    expect(res.body.data.name).toBe('Lost Art');
    expect(res.body.data.thumbnail).toBeNull();
    expect((await request(app).get(detail.body.data.thumbnailUrl)).status).toBe(404);
  });

  it('still downloads the content of a listing whose thumbnail went missing', async () => {
    const user = createUser();
    const created = await create(user, { name: 'Lost Art, Kept Content' });
    const detail = await request(app).get(`/api/worlds/${created.body.data.id}`);
    fs.unlinkSync(path.join(paths.THUMBNAILS_DIR, path.basename(detail.body.data.thumbnailUrl)));

    const res = await request(app).get(`/api/worlds/${created.body.data.id}/content`);

    expect(res.status).toBe(200);
    expect(res.body.data.contentData.worldOverview.name).toBe('Lost Art, Kept Content');
    expect(res.body.data.thumbnail).toBeNull();
  });

  it('will not label a file it cannot name a type for as jpeg', async () => {
    // The base64 path owes the route's answer: an unknown extension is a failure, not a type to guess.
    const good = path.join(paths.THUMBNAILS_DIR, 'planted-b64.jpeg');
    const bad = path.join(paths.THUMBNAILS_DIR, 'planted-b64.svg');
    fs.writeFileSync(good, 'jpeg-bytes');
    fs.writeFileSync(bad, '<svg/>');

    try {
      await expect(getThumbnailBase64('planted-b64.jpeg')).resolves.toMatch(/^data:image\/jpeg;base64,/);
      await expect(getThumbnailBase64('planted-b64.svg')).resolves.toBeNull();
    } finally {
      fs.unlinkSync(good);
      fs.unlinkSync(bad);
    }
  });

  it('is cacheable forever, because the name never gets reused', async () => {
    const user = createUser();
    const created = await create(user, { name: 'Cached' });
    const detail = await request(app).get(`/api/worlds/${created.body.data.id}`);

    const res = await request(app).get(detail.body.data.thumbnailUrl);

    expect(res.headers['cache-control']).toMatch(/immutable/);
    // The client and the server are different origins, so Helmet's default would block the image.
    expect(res.headers['cross-origin-resource-policy']).toBe('cross-origin');
  });
});
