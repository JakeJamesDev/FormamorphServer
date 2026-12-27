import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';
import { app, request, db } from './context.js';
import { createUser, authHeader, worldPayload, TINY_PNG, asCurrent } from './helpers.js';

const require = createRequire(import.meta.url);
const PatreonLink = require('../src/models/PatreonLink');

/**
 * Supporter-only worlds on the gated route: every embedded image is processed, other media passes through
 * unchanged (R8), links pass through, and the dependency routes follow R30.
 */

const staff = () => createUser({ accountType: 'admin' });

const supporter = () => {
  const user = createUser();
  PatreonLink.link({
    userId: user.id, patreonUserId: `p-${user.id}`, tier: 'supporter', pledgeStart: '2026-03-01T00:00:00.000+00:00',
    checkedAt: new Date().toISOString()
  });
  return user;
};

const AUDIO = 'data:audio/mpeg;base64,SUQzBAAAAAAA';
const MODEL = 'data:model/gltf-binary;base64,Z2xURgIAAAA=';
const AVATAR = 'data:application/octet-stream;base64,Vk1MQUJD';
const LINK = 'https://cdn.example.com/art.png';

/** A world with an image in each slot, plus audio, an Avatar and a 3D model. */
const richContent = (overrides = {}) => ({
  ...worldPayload().contentData,
  worldOverview: {
    name: 'Rich',
    thumbnail: TINY_PNG,
    bgm: AUDIO,
    mapBackground: { images: [{ data: TINY_PNG }] },
    vrmStore: { v1: { name: 'Avatar', file: { name: 'a.vrm', data: AVATAR } } }
  },
  entities: [{ id: 'e1', name: 'Mira', images: [{ data: TINY_PNG }, TINY_PNG], sound: { name: 's.mp3', data: AUDIO }, model: { name: 'm.glb', data: MODEL } }],
  locations: [{ id: 'l1', name: 'Dock', images: [{ data: TINY_PNG }], ambientSound: { name: 'a.mp3', data: AUDIO } }],
  bodies: [{ id: 'b1', backdrop: { kind: 'image', image: { data: TINY_PNG } } }],
  dictionaries: [{ id: 'd1', name: 'Terms', thumbnail: TINY_PNG }],
  ...overrides
});

const publish = (author, contentData, extra = {}) =>
  request(app).post('/api/worlds').set(authHeader(author)).send(worldPayload({ contentData, ...extra }));

const flag = (id, supporterOnly = true) =>
  request(app).put(`/api/worlds/${id}/supporter-only`).set(authHeader(staff())).send({ supporterOnly });

const gated = (id, user) => asCurrent(request(app).get(`/api/worlds/${id}/supporter-content`)).set(authHeader(user));

const flagged = async (contentData = richContent()) => {
  const author = createUser();
  const created = await publish(author, contentData);
  expect(created.status).toBe(201);
  expect((await flag(created.body.data.id)).status).toBe(200);
  return { id: created.body.data.id, author };
};

const isMarkedWebp = (value) => typeof value === 'string' && /^data:image\/webp;base64,/.test(value);

describe('the gated route serving a world', () => {
  it('marks the cover wherever it appears as a plain WebP string and leaves other media byte-equal', async () => {
    const { id } = await flagged();

    const res = await gated(id, supporter());
    expect(res.status).toBe(200);
    const content = res.body.data.contentData;

    expect(isMarkedWebp(content.worldOverview.thumbnail)).toBe(true);
    expect(isMarkedWebp(content.worldOverview.mapBackground.images[0].data)).toBe(true);
    expect(isMarkedWebp(content.entities[0].images[0].data)).toBe(true);
    expect(isMarkedWebp(content.entities[0].images[1])).toBe(true);
    expect(isMarkedWebp(content.locations[0].images[0].data)).toBe(true);
    expect(isMarkedWebp(content.bodies[0].backdrop.image.data)).toBe(true);
    expect(isMarkedWebp(content.dictionaries[0].thumbnail)).toBe(true);

    expect(content.worldOverview.bgm).toBe(AUDIO);
    expect(content.worldOverview.vrmStore.v1.file.data).toBe(AVATAR);
    expect(content.entities[0].sound.data).toBe(AUDIO);
    expect(content.entities[0].model.data).toBe(MODEL);
    expect(content.locations[0].ambientSound.data).toBe(AUDIO);
    expect(JSON.stringify(content)).not.toContain(TINY_PNG);
  });
});

describe('linked images and sounds on a Supporter-only world', () => {
  const linkedContent = () => richContent({
    entities: [{ id: 'e1', name: 'Mira', images: [{ data: TINY_PNG }, { data: LINK }] }],
    locations: [{ id: 'l1', name: 'Dock', backgroundImage: LINK }]
  });
  const served = async (id) => (await gated(id, supporter())).body.data.contentData;

  it('publishes one, and serves the links unchanged', async () => {
    const created = await publish(staff(), linkedContent(), { supporterOnly: true });

    expect(created.status).toBe(201);
    const content = await served(created.body.data.id);
    expect(content.entities[0].images[1].data).toBe(LINK);
    expect(content.locations[0].backgroundImage).toBe(LINK);
  });

  it('publishes one with a linked image and a linked sound in its Media List', async () => {
    const mediaList = {
      m1: { id: 'm1', name: 'Wren', kind: 'image', data: LINK },
      m2: { id: 'm2', name: 'Theme', kind: 'sound', data: 'https://cdn.example.com/theme.mp3' }
    };
    const created = await publish(staff(), richContent({ worldOverview: { name: 'Listed', mediaList } }), { supporterOnly: true });

    expect(created.status).toBe(201);
    expect((await served(created.body.data.id)).worldOverview.mediaList).toEqual(mediaList);
  });

  it('takes an update that adds a link, and stores it', async () => {
    const { id, author } = await flagged();

    const res = await request(app).put(`/api/worlds/${id}`).set(authHeader(author)).send({ contentData: linkedContent() });

    expect(res.status).toBe(200);
    expect((await served(id)).entities[0].images[1].data).toBe(LINK);
  });

  it('turns the flag on for a world that links images', async () => {
    const { id } = await flagged(linkedContent());

    expect((await served(id)).entities[0].images[1].data).toBe(LINK);
  });
});

describe('the dependency routes (R30)', () => {
  const declare = (owner, id, sourceIds) =>
    request(app).put(`/api/worlds/${id}/dependencies`).set(authHeader(owner)).send({ sourceIds });
  const dependencyContent = (worldId, sourceId) => asCurrent(request(app).get(`/api/worlds/${worldId}/dependencies/${sourceId}/content`));

  it("serves a Supporter-only world's public required source and add-on", async () => {
    const { id, author } = await flagged();
    const source = (await request(app).post('/api/worlds').set(authHeader(createUser()))
      .send({ name: 'Public Source', kind: 'entity', thumbnail: TINY_PNG, contentData: { name: 'x' } })).body.data;
    expect((await declare(author, id, [source.id])).status).toBe(200);

    const resolved = await asCurrent(request(app).get(`/api/worlds/${id}/dependencies`));
    expect(resolved.body.data.dependencies).toMatchObject([{ id: source.id, status: 'ok' }]);
    expect((await dependencyContent(id, source.id)).status).toBe(200);

    const componentAuthor = createUser();
    const component = (await request(app).post('/api/worlds').set(authHeader(componentAuthor))
      .send({ name: 'Add-on', kind: 'entity', thumbnail: TINY_PNG, contentData: { name: 'y' } })).body.data;
    expect((await request(app).put(`/api/worlds/${component.id}/compatibility`).set(authHeader(componentAuthor)).send({ worldIds: [id] })).status).toBe(200);

    const addons = await request(app).get(`/api/worlds/${id}/addons`);
    expect(addons.status).toBe(200);
    expect(addons.body.data.map((a) => a.id)).toEqual([component.id]);
  });

  it('refuses a Supporter-only dependency of a Supporter-only world', async () => {
    const { id, author } = await flagged();
    const source = (await request(app).post('/api/worlds').set(authHeader(createUser()))
      .send({ name: 'Locked Source', kind: 'entity', thumbnail: TINY_PNG, contentData: { name: 'z' } })).body.data;
    expect((await flag(source.id)).status).toBe(200);
    expect((await declare(author, id, [source.id])).status).toBe(200);

    expect((await dependencyContent(id, source.id)).status).toBe(403);
  });
});
