import { describe, it, expect, afterEach } from 'vitest';
import { createRequire } from 'module';
import { app, request, db, migrate } from './context.js';
import { createUser, authHeader, worldPayload, TINY_PNG } from './helpers.js';

const require = createRequire(import.meta.url);
const { formatOf, formatRelease } = require('../src/utils/contentFormat');
const { FROZEN_FORMATS, frozenFormatsFor, parseFormatsHeader } = require('../src/config/contentFormats');
const { compareVersions } = require('../src/config/clientVersion');
const PatreonLink = require('../src/models/PatreonLink');
const worldFixtures = require('./fixtures/content-formats/world-formats.json');
const entityFixtures = require('./fixtures/content-formats/entity-formats.json');
const dictionaryFixtures = require('./fixtures/content-formats/dictionary-formats.json');

/**
 * The newer-content gate on the server: each listing stores the format its content needs, and every content
 * door refuses a client that cannot read it with 426, so a shipped app shows Update Required, not a crash.
 */

const tag = () => Math.random().toString(16).slice(2, 8);
const person = (name = 'author') => createUser({ username: `${name}-${tag()}` });
const admin = () => createUser({ username: `admin-${tag()}`, accountType: 'admin' });
const mod = () => createUser({ username: `mod-${tag()}`, accountType: 'mod' });
const supporter = () => {
  const user = person('member');
  PatreonLink.link({
    userId: user.id, patreonUserId: `p-${user.id}`, tier: 'supporter', pledgeStart: '2026-03-01T00:00:00.000+00:00',
    checkedAt: new Date().toISOString()
  });
  return user;
};

const base = () => worldPayload().contentData;
/** A world whose gallery links the Media List: 3.8.0's shape, world format 13. */
const mediaListWorld = () => ({ ...base(), entities: [{ id: 'e', name: 'Wren', images: [{ mediaId: 'm1' }] }] });
/** A world with a weather Condition: 3.9.0's shape, world format 14. */
const weatherWorld = () => ({ ...base(), traits: [{ id: 't', name: 'T', requires: [{ all: [{ kind: 'weather', weather: 'rain' }] }] }] });
/** An entity whose gallery links the Media List: entity format 11. */
const mediaListEntity = () => ({ id: 'e', name: 'Marsh Warden', images: [{ mediaId: 'm1' }] });

const publish = (user, over = {}) => request(app).post('/api/worlds').set(authHeader(user)).send(worldPayload(over));
const publishEntity = (user, contentData, over = {}) => request(app).post('/api/worlds').set(authHeader(user))
  .send({ name: 'Marsh Warden', kind: 'entity', thumbnail: TINY_PNG, contentData, ...over });
const edit = (id, user, body) => request(app).put(`/api/worlds/${id}`).set(authHeader(user)).send(body);
const setReview = (value) => request(app).put('/api/settings/listing_review').set(authHeader(admin())).send({ value });
const flag = (id) => request(app).put(`/api/worlds/${id}/supporter-only`).set(authHeader(admin())).send({ supporterOnly: true });
const declare = (user, id, sourceIds) => request(app).put(`/api/worlds/${id}/dependencies`).set(authHeader(user)).send({ sourceIds });

// A failed seed must not leave review on for the tests after it.
afterEach(() => setReview(false));

/** A request as a client sends it: `client` is the identity header, `formats` the formats header. */
const as = (req, { client, formats } = {}) => {
  if (client) req.set('X-Formamorph-Client', client);
  if (formats) req.set('X-Formamorph-Formats', formats);
  return req;
};

const created = async (res) => {
  expect(res.status).toBe(201);
  return res.body.data;
};

/**
 * Every content door, each seeded around one listing whose content is `content` of `kind`. `call` asks that
 * door for it the way a client of the given identity would.
 */
const DOORS = [
  {
    name: 'world content',
    kind: 'world',
    seed: async (content) => {
      const world = await created(await publish(person(), { contentData: content }));
      return (client) => as(request(app).get(`/api/worlds/${world.id}/content`), client);
    }
  },
  {
    name: 'add-on content',
    kind: 'entity',
    seed: async (content) => {
      const world = await created(await publish(person()));
      const componentAuthor = person('component');
      const component = await created(await publishEntity(componentAuthor, content));
      const offer = await request(app).put(`/api/worlds/${component.id}/compatibility`).set(authHeader(componentAuthor)).send({ worldIds: [world.id] });
      expect(offer.status).toBe(200);
      return (client) => as(request(app).get(`/api/worlds/${component.id}/content`), client);
    }
  },
  {
    name: 'supporter content',
    kind: 'world',
    seed: async (content) => {
      const world = await created(await publish(person(), { contentData: content }));
      expect((await flag(world.id)).status).toBe(200);
      const member = supporter();
      return (client) => as(request(app).get(`/api/worlds/${world.id}/supporter-content`).set(authHeader(member)), client);
    }
  },
  {
    name: 'required-source content',
    kind: 'entity',
    seed: async (content) => {
      const author = person();
      const world = await created(await publish(author));
      const source = await created(await publishEntity(person('source'), content));
      expect((await declare(author, world.id, [source.id])).status).toBe(200);
      return (client) => as(request(app).get(`/api/worlds/${world.id}/dependencies/${source.id}/content`), client);
    }
  },
  {
    name: 'dependencies list',
    kind: 'world',
    seed: async (content) => {
      const world = await created(await publish(person(), { contentData: content }));
      return (client) => as(request(app).get(`/api/worlds/${world.id}/dependencies`), client);
    }
  },
  {
    name: 'staff review of a held update',
    kind: 'world',
    seed: async (content) => {
      await setReview(false);
      const author = person();
      const world = await created(await publish(author));
      await setReview(true);
      expect((await edit(world.id, author, { contentData: content })).status).toBe(200);
      const staff = mod();
      await setReview(false);
      return (client) => as(request(app).get(`/api/reviews/${world.id}/content`).set(authHeader(staff)), client);
    }
  },
  {
    name: 'staff review of a new listing',
    kind: 'world',
    seed: async (content) => {
      await setReview(true);
      const world = await created(await publish(person(), { contentData: content }));
      await setReview(false);
      const staff = mod();
      return (client) => as(request(app).get(`/api/reviews/${world.id}/content`).set(authHeader(staff)), client);
    }
  }
];

const NEWER = { world: mediaListWorld, entity: mediaListEntity };
const OLDEST = { world: base, entity: () => ({ id: 'e', name: 'Marsh Warden' }) };
/** The formats header one format below, and at, the newer listing's format. */
const BELOW = { world: 'world=12,entity=12', entity: 'world=14,entity=10' };
const AT = { world: 'world=13,entity=12', entity: 'world=14,entity=11' };
const FEATURE = { world: 'This world', entity: 'This entity' };

describe.each(DOORS)('the $name door', ({ kind, seed }) => {
  it('refuses a client with X-Formamorph-Formats only above its formats', async () => {
    const call = await seed(NEWER[kind]());

    const refused = await call({ client: '3.9.0 web', formats: BELOW[kind] });
    expect(refused.status).toBe(426);
    expect(refused.body).toEqual({
      success: false,
      code: 'CLIENT_UPDATE_REQUIRED',
      minVersion: '3.8.0',
      feature: FEATURE[kind],
      error: `${FEATURE[kind]} requires Formamorph 3.8.0.`
    });

    expect((await call({ client: '3.9.0 web', formats: AT[kind] })).status).toBe(200);
  });

  it('reads a shipped client by the frozen table, at and below the last frozen release', async () => {
    const call = await seed(NEWER[kind]());

    expect((await call({ client: '3.7.0 web' })).status).toBe(426);
    expect((await call({ client: '3.8.0 android' })).status).toBe(200);
    expect((await call({ client: '3.9.0 windows' })).status).toBe(200);
  });

  it('uses the oldest row for a request with no client header, and still serves the oldest format', async () => {
    expect((await (await seed(NEWER[kind]()))()).status).toBe(426);
    expect((await (await seed(OLDEST[kind]()))()).status).toBe(200);
  });
});

describe('the dependencies list', () => {
  const seedWorld = async (sourceContent) => {
    const author = person();
    const world = await created(await publish(author));
    const readable = await created(await publishEntity(person('source'), OLDEST.entity(), { name: 'Old Source' }));
    const newer = await created(await publishEntity(person('source'), sourceContent));
    expect((await declare(author, world.id, [readable.id, newer.id])).status).toBe(200);
    return (client) => as(request(app).get(`/api/worlds/${world.id}/dependencies`), client);
  };

  it('refuses a readable world with one unreadable required source', async () => {
    const list = await seedWorld(mediaListEntity());

    const refused = await list({ client: '3.7.0 web' });
    expect(refused.status).toBe(426);
    expect(refused.body).toMatchObject({ feature: 'A required source', minVersion: '3.8.0' });
    expect((await list({ client: '3.8.0 web' })).status).toBe(200);
  });

  it('names no version when a refused source has a format with no known release', async () => {
    const list = await seedWorld({ ...mediaListEntity(), format: 40 });

    const refused = await list({ client: '3.9.0 web' });
    expect(refused.status).toBe(426);
    expect(refused.body).toMatchObject({ feature: 'A required source', minVersion: '', error: 'A required source requires a Formamorph update.' });
  });
});

describe('the 426 body', () => {
  it('carries the same feature for two refusals of one type in a row', async () => {
    const first = await created(await publish(person(), { contentData: mediaListWorld() }));
    const second = await created(await publish(person(), { contentData: weatherWorld() }));

    const a = await as(request(app).get(`/api/worlds/${first.id}/content`), { client: '3.7.0 web' });
    const b = await as(request(app).get(`/api/worlds/${second.id}/content`), { client: '3.7.0 web' });

    expect([a.status, b.status]).toEqual([426, 426]);
    expect(a.body.feature).toBe(b.body.feature);
    expect([a.body.minVersion, b.body.minVersion]).toEqual(['3.8.0', '3.9.0']);
  });

  it('names a prompt preset and no version for the renamed prompt format', async () => {
    const prompt = await created(await request(app).post('/api/worlds').set(authHeader(person())).send({
      kind: 'prompt', name: 'Slow Burn', description: '', models: ['Cydonia-24B'],
      contentData: { formamorphKind: 'prompt', format: 2, appVersion: '3.10.0', preset: { name: 'Slow Burn' } }
    }));

    const refused = await as(request(app).get(`/api/worlds/${prompt.id}/content`), { client: '3.9.0 web' });
    expect(refused.status).toBe(426);
    expect(refused.body).toMatchObject({ feature: 'This prompt preset', minVersion: '' });
  });
});

describe('the stored format', () => {
  const rowFormat = (id) => db.prepare('SELECT format FROM worlds WHERE id = ?').get(id).format;

  it('is read from content at publish and at update, and served on every listing row', async () => {
    const author = person();
    const world = await created(await publish(author, { contentData: mediaListWorld() }));
    expect(world.format).toBe(13);

    const updated = await edit(world.id, author, { contentData: weatherWorld() });
    expect(updated.status).toBe(200);
    expect(rowFormat(world.id)).toBe(14);
    const details = (await request(app).get(`/api/worlds/${world.id}`)).body.data;
    expect(details).toMatchObject({ format: 14, min_version: '3.9.0' });
    const card = (await request(app).get('/api/worlds')).body.data.find((row) => row.id === world.id);
    expect(card).toMatchObject({ format: 14, min_version: '3.9.0' });

    // A name-only edit sends no content, so the format stays.
    expect((await edit(world.id, author, { name: 'Renamed' })).status).toBe(200);
    expect(rowFormat(world.id)).toBe(14);
  });

  it('trusts a stamped format over the shape', async () => {
    const world = await created(await publish(person(), { contentData: { ...base(), formamorphKind: 'world', format: 20, appVersion: '3.11.0' } }));
    expect(rowFormat(world.id)).toBe(20);
    // A format past this server's table names no release.
    expect((await request(app).get(`/api/worlds/${world.id}`)).body.data.min_version).toBeNull();
  });

  it('is carried on dependency and add-on rows', async () => {
    const author = person();
    const world = await created(await publish(author));
    const source = await created(await publishEntity(person('source'), mediaListEntity()));
    expect((await declare(author, world.id, [source.id])).status).toBe(200);
    const componentAuthor = person('component');
    const component = await created(await publishEntity(componentAuthor, OLDEST.entity(), { name: 'Add-on' }));
    const offer = await request(app).put(`/api/worlds/${component.id}/compatibility`).set(authHeader(componentAuthor)).send({ worldIds: [world.id] });
    expect(offer.status).toBe(200);

    const dependencies = await as(request(app).get(`/api/worlds/${world.id}/dependencies`), { client: '3.9.0 web' });
    expect(dependencies.body.data.dependencies[0].listing).toMatchObject({ format: 11, min_version: '3.8.0' });

    // The add-ons list never refuses: an unreadable add-on is refused alone, at its own content.
    const addons = await as(request(app).get(`/api/worlds/${world.id}/addons`), { client: '2.17.0 web' });
    expect(addons.status).toBe(200);
    expect(addons.body.data.map((row) => row.format)).toEqual([1]);
  });

  it('is held with a pending update, shown to its author, and applied at approval', async () => {
    await setReview(false);
    const author = person();
    const world = await created(await publish(author));
    await setReview(true);
    expect((await edit(world.id, author, { contentData: mediaListWorld() })).status).toBe(200);

    expect(rowFormat(world.id)).toBe(1);
    const details = await request(app).get(`/api/worlds/${world.id}`).set(authHeader(author));
    expect(details.body.data.pending_update.format).toBe(13);
    const card = (await request(app).get('/api/worlds').set(authHeader(author))).body.data.find((row) => row.id === world.id);
    expect(card.pending_preview.format).toBe(13);

    expect((await request(app).post(`/api/reviews/${world.id}/approve`).set(authHeader(mod()))).status).toBe(200);
    expect(rowFormat(world.id)).toBe(13);
    await setReview(false);
  });
});

describe('the format backfill', () => {
  it('fills existing listings and held updates from their content, and leaves Avatars empty', async () => {
    await setReview(false);
    const author = person();
    const world = await created(await publish(author, { contentData: weatherWorld() }));
    const entity = await created(await publishEntity(person('source'), mediaListEntity()));
    const held = await created(await publish(author));
    await setReview(true);
    expect((await edit(held.id, author, { contentData: mediaListWorld() })).status).toBe(200);
    await setReview(false);
    const avatar = await created(await publish(person()));

    db.prepare('UPDATE worlds SET format = NULL WHERE id IN (?, ?, ?, ?)').run(world.id, entity.id, held.id, avatar.id);
    db.prepare("UPDATE worlds SET kind = 'model' WHERE id = ?").run(avatar.id);
    db.prepare("UPDATE pending_updates SET fields = json_remove(fields, '$.format') WHERE world_id = ?").run(held.id);

    expect(migrate(db)).toContain('listingFormat');

    const format = (id) => db.prepare('SELECT format FROM worlds WHERE id = ?').get(id).format;
    expect([format(world.id), format(entity.id), format(held.id), format(avatar.id)]).toEqual([14, 11, 1, null]);
    const fields = JSON.parse(db.prepare('SELECT fields FROM pending_updates WHERE world_id = ?').get(held.id).fields);
    expect(fields.format).toBe(13);
    expect((await request(app).get(`/api/worlds/${avatar.id}`)).body.data.format).toBeNull();

    // An Avatar has no format, so no door checks it.
    expect((await request(app).get(`/api/worlds/${avatar.id}/content`)).status).toBe(200);
  });
});

describe('the detector port', () => {
  it.each(worldFixtures.cases)('detects world format $format for $signal', ({ format, world }) => {
    expect(formatOf('world', world)).toBe(format);
  });

  it.each(entityFixtures.cases)('detects entity format $format for $signal', ({ format, entity }) => {
    expect(formatOf('entity', entity)).toBe(format);
  });

  it.each(dictionaryFixtures.cases)('detects dictionary format $format for $signal', ({ format, dictionary }) => {
    expect(formatOf('dictionary', dictionary)).toBe(format);
  });

  it('reads a released prompt preset or mascot card by its old format field, and a stamp over it', () => {
    expect(formatOf('prompt', { kind: 'formamorph-prompt-preset', formatVersion: 1 })).toBe(1);
    expect(formatOf('prompt', { formamorphKind: 'prompt', format: 2 })).toBe(2);
    expect(formatOf('mascot', { formamorphKind: 'mascot', version: 1, appVersion: '3.9.0' })).toBe(1);
    expect(formatOf('mascot', { formamorphKind: 'mascot', format: 2, appVersion: '3.10.0' })).toBe(2);
  });

  it('gives an Avatar no format', () => {
    expect(formatOf('model', { vrm: 'data:application/octet-stream;base64,AA' })).toBeNull();
  });
});

describe('the frozen table', () => {
  /** The highest format of `kind` whose first release is at or below `version`. */
  const highestRead = (kind, version) => {
    let high = 1;
    for (let format = 2; formatRelease(kind, format); format++) {
      if (compareVersions(formatRelease(kind, format), version) <= 0) high = format;
    }
    return high;
  };

  it('agrees with each format\'s first release for every frozen version', () => {
    for (const { version, formats } of FROZEN_FORMATS) {
      for (const kind of ['world', 'entity', 'dictionary']) expect([version, kind, formats[kind]]).toEqual([version, kind, highestRead(kind, version)]);
      expect([formats.prompt, formats.mascot]).toEqual([1, 1]);
    }
    expect(FROZEN_FORMATS[FROZEN_FORMATS.length - 1].version).toBe('3.9.0');
  });

  it('picks the newest row at or below a version, the oldest below 2.17.0, and the 3.9.0 row above it', () => {
    expect(frozenFormatsFor('3.3.2').world).toBe(8);
    expect(frozenFormatsFor('3.9.0-beta.1').world).toBe(13);
    expect(frozenFormatsFor('0.0.0').world).toBe(1);
    expect(frozenFormatsFor('2.16.4').world).toBe(1);
    expect(frozenFormatsFor('3.10.2').world).toBe(14);
  });
});

describe('the X-Formamorph-Formats header', () => {
  it('reads comma-separated kind=format pairs and drops unknown kinds', () => {
    expect(parseFormatsHeader('world=14, entity=12,dictionary=3,save=14,prompt=2,mascot=2'))
      .toEqual({ world: 14, entity: 12, dictionary: 3, prompt: 2, mascot: 2 });
  });

  it('reads as absent when malformed', () => {
    for (const value of [undefined, '', 'world', 'world=x', 'world=14;entity=12', 'world=0', 'world=14,', `world=${'1'.repeat(7)}`]) {
      expect(parseFormatsHeader(value)).toBeNull();
    }
  });

  it('falls back to the frozen row for a kind the header omits', async () => {
    const source = await created(await publishEntity(person(), mediaListEntity()));
    const call = (client) => as(request(app).get(`/api/worlds/${source.id}/content`), client);

    expect((await call({ client: '3.7.0 web', formats: 'world=14' })).status).toBe(426);
    expect((await call({ client: '3.8.0 web', formats: 'world=14' })).status).toBe(200);
  });

  it('is allowed by CORS', async () => {
    const res = await request(app).options('/api/worlds').set('Origin', 'http://localhost:5173').set('Access-Control-Request-Headers', 'x-formamorph-formats');
    expect(res.headers['access-control-allow-headers']).toMatch(/X-Formamorph-Formats/);
  });
});
