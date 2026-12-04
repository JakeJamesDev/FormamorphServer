import { describe, it, expect } from 'vitest';
import { app, request, db } from './context.js';
import { createUser, authHeader, worldPayload } from './helpers.js';

/** `GET /api/comments/:id`: a comment is read only by someone who can read its listing. */

const read = (id, user) => {
  const req = request(app).get(`/api/comments/${id}`);
  return user ? req.set(authHeader(user)) : req;
};

const seed = async () => {
  const owner = createUser();
  const world = (await request(app).post('/api/worlds').set(authHeader(owner)).send(worldPayload())).body.data;
  const comment = (await request(app).post(`/api/worlds/${world.id}/comments`).set(authHeader(owner))
    .send({ content: 'A note for the thread.' })).body.data;
  return { owner, worldId: world.id, commentId: comment.id };
};

describe('a comment read by its id', () => {
  it('is open to a guest while its listing is', async () => {
    const { commentId } = await seed();

    const res = await read(commentId);

    expect(res.status).toBe(200);
    expect(res.body.data.content).toBe('A note for the thread.');
  });

  it.each([
    ['waits for review', "UPDATE worlds SET moderation_state = 'pending' WHERE id = ?"],
    ['is quarantined', "UPDATE worlds SET quarantined_at = '2026-01-01T00:00:00.000Z' WHERE id = ?"],
    ['is unlisted', "UPDATE worlds SET visibility = 'unlisted' WHERE id = ?"]
  ])('is a 404 to a guest and to another account while its listing %s', async (_state, sql) => {
    const { owner, worldId, commentId } = await seed();
    db.prepare(sql).run(worldId);

    expect((await read(commentId)).status).toBe(404);
    expect((await read(commentId, createUser())).status).toBe(404);
    expect((await read(commentId, owner)).status).toBe(200);
    expect((await read(commentId, createUser({ accountType: 'mod' }))).status).toBe(200);
  });
});
