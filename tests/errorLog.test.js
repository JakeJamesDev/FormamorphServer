import { describe, it, expect, vi, afterEach } from 'vitest';
import util from 'util';
import { app, request } from './context.js';

/** What the error handler writes to the log for a request it refuses. */

const SECRET = 'correct-horse-battery';

afterEach(() => vi.restoreAllMocks());

describe('the log line for a body that will not parse', () => {
  it('names the failure and the route, and holds none of the body', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});

    const res = await request(app)
      .post('/api/auth/login')
      .set('Content-Type', 'application/json')
      .send(`{"username": "wren", "password": "${SECRET}", `);

    expect(res.status).toBe(400);
    const lines = logged.mock.calls.map((args) => args.map((arg) => util.inspect(arg, { depth: 6 })).join(' '));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('entity.parse.failed 400 POST /api/auth/login');
    expect(lines.join('\n')).not.toContain(SECRET);
    expect(lines.join('\n')).not.toContain('wren');
  });
});
