import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';
import { app, request, db } from './context.js';
import { createUser, authHeader, worldPayload, TINY_PNG } from './helpers.js';
import { makeVrm1, PASSING_META } from './glbFixture.js';

const require = createRequire(import.meta.url);
const bundled = require('./fixtures/bundled-world.json');

/**
 * Publish and update share one set of content checks. Refusals that other suites already send to both
 * routes (World size, bundled World, linked images, default Avatar, license gate) are not repeated here.
 */

const admin = () => createUser({ accountType: 'admin' });
const post = (user, body) => request(app).post('/api/worlds').set(authHeader(user)).send(body);
const put = (user, id, body) => request(app).put(`/api/worlds/${id}`).set(authHeader(user)).send(body);

const LINK = 'https://cdn.example.com/art.png';
const linked = (content) => ({ ...content, worldOverview: { ...content.worldOverview, thumbnail: LINK } });

const prompt = () => ({
  name: 'Fixture Prompt', kind: 'prompt', models: ['Cydonia-24B'], contentData: { appVersion: '2.0.3' }
});
const avatar = () => ({
  name: 'Fixture Avatar', kind: 'model',
  contentData: { vrm: `data:model/vnd.vrm;base64,${makeVrm1(PASSING_META).toString('base64')}` }
});

const NOT_A_LIST = 'models must be an array of model names';
const NO_MODEL = 'A prompt must name at least one model it works with';

const REFUSED = [
  ['models that are not a list', prompt, { models: 'Cydonia' }, NOT_A_LIST],
  ['an empty model list', prompt, { models: [] }, NO_MODEL],
  ['oversized content and no model, as a size refusal', prompt,
    { models: [], contentData: { padding: 'x'.repeat(1024 * 1024) } }, 'Prompt content exceeds the 1MB limit'],
  ['an Avatar with no vrm data URL', avatar, { contentData: { vrm: 'nope' } }, 'Avatar content must include a vrm data URL']
];

describe('publish and update refuse the same input the same way', () => {
  it.each(REFUSED)('%s', async (_label, base, bad, error) => {
    const author = createUser();
    const created = await post(author, base());
    expect(created.status).toBe(201);
    const body = { contentData: base().contentData, ...bad };

    for (const res of [await post(author, { ...base(), ...body }), await put(author, created.body.data.id, body)]) {
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ success: false, error });
    }
  });

  it('a bundled World with a linked image on a Supporter-only World, as a bundled refusal', async () => {
    const author = admin();
    const created = await post(author, worldPayload({ supporterOnly: true }));
    const contentData = linked(bundled);
    const published = await post(author, worldPayload({ supporterOnly: true, contentData }));
    const updated = await put(author, created.body.data.id, { contentData });

    expect(published.body.error).toMatch(/bundled world/);
    expect(updated.body).toEqual(published.body);
    expect(updated.status).toBe(published.status);
  });
});

describe('an update of a World whose Supporter-only end date has passed', () => {
  it('takes linked images before the sweep clears the flag', async () => {
    const author = admin();
    const { id } = (await post(author, worldPayload({ supporterOnly: true }))).body.data;
    db.prepare('UPDATE worlds SET supporter_until = ? WHERE id = ?').run(new Date(Date.now() - 1000).toISOString(), id);

    const res = await put(author, id, { contentData: linked(worldPayload().contentData) });

    expect(res.status).toBe(200);
    expect(db.prepare('SELECT supporter_only FROM worlds WHERE id = ?').get(id).supporter_only).toBe(1);
  });
});

describe('the tags of a listing', () => {
  const overview = (tags) => ({ name: 'Tagged', tags });
  const inside = { contentData: { ...worldPayload().contentData, worldOverview: overview(['inside']) } };
  const beside = { worldOverview: overview(['beside']) };
  const own = { tags: ['own'] };
  const plain = { contentData: { ...worldPayload().contentData, worldOverview: { name: 'Tagged' } } };

  it.each([
    ['the World overview inside the content', { ...inside, ...beside, ...own }, ['inside']],
    ['then the World overview beside the content', { ...plain, ...beside, ...own }, ['beside']],
    ['then the request', { ...plain, ...own }, ['own']]
  ])('come from %s, on both routes', async (_label, fields, expected) => {
    const author = createUser();
    const created = await post(author, worldPayload({ thumbnail: TINY_PNG, ...fields }));
    expect(created.body.data.tags).toEqual(expected);

    const other = (await post(author, worldPayload())).body.data;
    const updated = await put(author, other.id, fields);
    expect(updated.body.data.tags).toEqual(expected);
  });
});
