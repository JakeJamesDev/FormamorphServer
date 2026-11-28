import { describe, it, expect } from 'vitest';
import { app, request, db } from './context.js';
import { createUser, authHeader, worldPayload } from './helpers.js';

const HEADER = 'x-content-size';

// Holds multi-byte characters, so a character count would not match.
const MULTI_BYTE = 'Fen — 沼 🌿';

const publish = async () => {
  const created = await request(app)
    .post('/api/worlds')
    .set(authHeader(createUser()))
    .send(worldPayload({ name: MULTI_BYTE }));
  expect(created.status).toBe(201);
  return created.body.data.id;
};

const download = (id) => request(app).get(`/api/worlds/${id}/content`);

describe('X-Content-Size on listing content', () => {
  it('states the byte length of the body it sent', async () => {
    const res = await download(await publish()).set('Accept-Encoding', 'identity');

    expect(res.status).toBe(200);
    expect(res.text).toContain(MULTI_BYTE);
    const bytes = Buffer.byteLength(res.text);
    expect(bytes).toBeGreaterThan(res.text.length);
    expect(res.headers[HEADER]).toBe(String(bytes));
    expect(res.headers['content-length']).toBe(String(bytes));
  });

  it('sends compact JSON with the JSON content type, as res.json does', async () => {
    const res = await download(await publish());

    expect(res.headers['content-type']).toBe('application/json; charset=utf-8');
    expect(res.text).toBe(JSON.stringify({ success: true, data: res.body.data }));
  });

  it('sends no size with a 404', async () => {
    const res = await download('no-such-listing');

    expect(res.status).toBe(404);
    expect(res.headers[HEADER]).toBeUndefined();
  });

  it('sends no size with a 403', async () => {
    const id = await publish();
    db.prepare('UPDATE worlds SET supporter_only = 1 WHERE id = ?').run(id);

    const res = await download(id);

    expect(res.status).toBe(403);
    expect(res.headers[HEADER]).toBeUndefined();
  });

  it('lets a cross-origin reader see it', async () => {
    const res = await download(await publish()).set('Origin', 'https://play.example');

    expect(res.headers['access-control-expose-headers'].split(',')).toContain('X-Content-Size');
  });
});
