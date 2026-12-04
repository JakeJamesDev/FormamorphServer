import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';
import { app, request } from './context.js';
import { createUser, authHeader, worldPayload } from './helpers.js';

const require = createRequire(import.meta.url);
const { PUBLISH_LIMIT, UPDATE_LIMIT } = require('../src/config/publishLimit');
const { COMMENT_LIMIT } = require('../src/config/commentLimit');

/** The update and comment budgets, the staff pass on every listing budget, and the update's ownership check. */

// Not JSON, so a 400 can only come from the parser.
const BROKEN = '{"name": ';

const sendRaw = (req) => req.set('Content-Type', 'application/json').send(BROKEN);

const publish = (user, body = worldPayload()) =>
  request(app).post('/api/worlds').set(authHeader(user)).send(body);

const update = (user, id, body = { name: 'Renamed' }) =>
  request(app).put(`/api/worlds/${id}`).set(authHeader(user)).send(body);

const comment = (user, worldId, content = 'Nice world') =>
  request(app).post(`/api/worlds/${worldId}/comments`).set(authHeader(user)).send({ content });

const listingOf = async (author) => (await publish(author)).body.data.id;

describe('ownership on update, before the parse', () => {
  it('refuses a stranger with 403, even for a body that is not JSON', async () => {
    const id = await listingOf(createUser());

    const res = await sendRaw(request(app).put(`/api/worlds/${id}`).set(authHeader(createUser())));

    expect(res.status).toBe(403);
    expect(res.body.error).toBe('Not authorized to update this world');
  });

  it('lets the author through to the parser', async () => {
    const author = createUser();
    const id = await listingOf(author);

    const res = await sendRaw(request(app).put(`/api/worlds/${id}`).set(authHeader(author)));

    expect(res.status).toBe(400);
  });

  it('lets a mod update another account\'s listing', async () => {
    const id = await listingOf(createUser());

    const res = await update(createUser({ accountType: 'mod' }), id);

    expect(res.status).toBe(200);
    expect(res.body.data.name).toBe('Renamed');
  });

  it('refuses a mod on an admin\'s listing', async () => {
    const id = await listingOf(createUser({ accountType: 'admin' }));

    expect((await update(createUser({ accountType: 'mod' }), id)).status).toBe(403);
  });

  it('answers a missing listing with 404 World not found', async () => {
    const res = await update(createUser(), 'no-such-listing');

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ success: false, error: 'World not found' });
  });

  it('answers a missing listing with 404 before the validators, for a name over 100 characters', async () => {
    const res = await update(createUser(), 'no-such-listing', { name: 'x'.repeat(101) });

    expect(res.status).toBe(404);
  });

  it('answers a missing listing with 404 before the parser', async () => {
    const res = await sendRaw(request(app).put('/api/worlds/no-such-listing').set(authHeader(createUser())));

    expect(res.status).toBe(404);
  });
});

describe('the update budget', () => {
  it('counts every attempt of one account, refused ones too, and leaves other accounts alone', async () => {
    const spender = createUser();
    const own = await listingOf(spender);
    const foreign = await listingOf(createUser());

    const first = await update(spender, own);
    expect(first.status).toBe(200);
    expect(Number(first.headers['ratelimit-limit'])).toBe(UPDATE_LIMIT);

    // The rest of the budget goes on updates the ownership check refuses.
    for (let i = 1; i < UPDATE_LIMIT; i += 1) {
      expect((await update(spender, foreign)).status).toBe(403);
    }

    expect((await update(spender, own)).status).toBe(429);

    const other = createUser();
    expect((await update(other, await listingOf(other))).status).toBe(200);
  });

  it('is apart from the publish budget', async () => {
    const spender = createUser();
    const own = await listingOf(spender);
    for (let i = 0; i < UPDATE_LIMIT; i += 1) await update(spender, own);

    expect((await publish(spender)).status).toBe(201);
  });

  it('refuses a spent account before the parser reads its body', async () => {
    const spender = createUser();
    const own = await listingOf(spender);
    for (let i = 0; i < UPDATE_LIMIT; i += 1) await update(spender, own);

    const res = await sendRaw(request(app).put(`/api/worlds/${own}`).set(authHeader(spender)));

    expect(res.status).toBe(429);
  });
});

describe('the listing comment budget', () => {
  it('refuses the comment past the budget, and leaves other accounts alone', async () => {
    const id = await listingOf(createUser());
    const talker = createUser();

    for (let i = 0; i < COMMENT_LIMIT; i += 1) {
      expect((await comment(talker, id)).status).toBe(201);
    }

    const over = await comment(talker, id);
    expect(over.status).toBe(429);
    expect(Number(over.headers['ratelimit-limit'])).toBe(COMMENT_LIMIT);

    expect((await comment(createUser(), id)).status).toBe(201);
  });

  it('refuses a spent account before the parser reads its body', async () => {
    const id = await listingOf(createUser());
    const talker = createUser();
    for (let i = 0; i < COMMENT_LIMIT; i += 1) await comment(talker, id);

    const res = await sendRaw(request(app).post(`/api/worlds/${id}/comments`).set(authHeader(talker)));

    expect(res.status).toBe(429);
  });

  it('asks for sign-in before the parser reads the body', async () => {
    const id = await listingOf(createUser());

    expect((await sendRaw(request(app).post(`/api/worlds/${id}/comments`))).status).toBe(401);
  });

  it('does not count feedback replies, and does not refuse them', async () => {
    const id = await listingOf(createUser());
    const talker = createUser();
    const thread = await request(app).post('/api/feedback').set(authHeader(talker))
      .send({ title: 'Save button does nothing', category: 'crash', body: 'Pressing save just spins.' });
    const reply = () => request(app).post(`/api/feedback/${thread.body.data.id}/comments`)
      .set(authHeader(talker)).send({ body: 'Still happens.' });

    for (let i = 0; i < COMMENT_LIMIT; i += 1) expect((await reply()).status).toBe(201);
    for (let i = 0; i < COMMENT_LIMIT; i += 1) expect((await comment(talker, id)).status).toBe(201);

    expect((await reply()).status).toBe(201);
  });
});

describe('staff and the listing budgets', () => {
  it('never refuses a staff publish', async () => {
    const staffer = createUser({ accountType: 'mod' });

    for (let i = 0; i <= PUBLISH_LIMIT; i += 1) {
      expect((await publish(staffer)).status).toBe(201);
    }
  });

  it('never refuses a staff update', async () => {
    const staffer = createUser({ accountType: 'mod' });
    const id = await listingOf(staffer);

    for (let i = 0; i <= UPDATE_LIMIT; i += 1) {
      expect((await update(staffer, id)).status).toBe(200);
    }
  });

  it('never refuses a staff comment', async () => {
    const id = await listingOf(createUser());
    const staffer = createUser({ accountType: 'admin' });

    for (let i = 0; i <= COMMENT_LIMIT; i += 1) {
      expect((await comment(staffer, id)).status).toBe(201);
    }
  });
});
