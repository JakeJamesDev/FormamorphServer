import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';
import { app, request } from './context.js';
import { createUser, authHeader, worldPayload } from './helpers.js';

const require = createRequire(import.meta.url);
const { PUBLISH_LIMIT } = require('../src/config/publishLimit');

/** What a publish or an update must pass before the server parses its body. */

// Not JSON, so a 400 can only come from the parser.
const BROKEN = '{"name": ';

const sendRaw = (req) => req.set('Content-Type', 'application/json').send(BROKEN);

const publish = (user, body = worldPayload()) =>
  request(app).post('/api/worlds').set(authHeader(user)).send(body);

describe('the body parse on publish and update', () => {
  it('does not run for a publish with no sign-in', async () => {
    const res = await sendRaw(request(app).post('/api/worlds'));

    expect(res.status).toBe(401);
  });

  it('does not run for an update with no sign-in', async () => {
    const owner = createUser();
    const { id } = (await publish(owner)).body.data;

    const res = await sendRaw(request(app).put(`/api/worlds/${id}`));

    expect(res.status).toBe(401);
  });

  it('runs for a signed-in account, which gets the parser\'s answer', async () => {
    const res = await sendRaw(request(app).post('/api/worlds').set(authHeader(createUser())));

    expect(res.status).toBe(400);
  });
});

describe('the publish budget', () => {
  it('counts every attempt of one account, refused ones too, and leaves other accounts alone', async () => {
    const spender = createUser();

    const first = await publish(spender);
    expect(first.status).toBe(201);
    expect(Number(first.headers['ratelimit-limit'])).toBe(PUBLISH_LIMIT);

    // The rest of the budget goes on attempts the validators refuse.
    for (let i = 1; i < PUBLISH_LIMIT; i += 1) {
      expect((await publish(spender, {})).status).toBe(400);
    }

    expect((await publish(spender)).status).toBe(429);
    expect((await publish(createUser())).status).toBe(201);
  });

  it('refuses a spent account before the parser reads its body', async () => {
    const spender = createUser();
    for (let i = 0; i < PUBLISH_LIMIT; i += 1) await publish(spender, {});

    const res = await sendRaw(request(app).post('/api/worlds').set(authHeader(spender)));

    expect(res.status).toBe(429);
  });
});
