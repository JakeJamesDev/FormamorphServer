import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { createRequire } from 'module';
import crypto from 'crypto';
import fs from 'fs';
import { app, request, db, migrate } from './context.js';
import { createUser, authHeader } from './helpers.js';
import { status, useFakeUpstream } from './fakeUpstream.js';

const require = createRequire(import.meta.url);
const Setting = require('../src/models/Setting');
const Policy = require('../src/models/Policy');
const PatreonLink = require('../src/models/PatreonLink');
const { HOSTED_AI } = require('../src/config/hostedAi');

/**
 * The shared window fit fixture: request bodies and the estimate the server makes for each.
 *
 * The client copies this file byte for byte and pins the same hash. A change here needs the same change there.
 */

const FIXTURE = new URL('./fixtures/hostedWindowFit.json', import.meta.url);
const FIXTURE_SHA256 = '435b60f7433d83ddc9a1b6aa80cee5c874589eb6af9fab220c60d8628218ee18';

const bytes = fs.readFileSync(FIXTURE);
const fixture = JSON.parse(bytes.toString('utf8'));

const SETTINGS = {
  models: [{ id: 'main', model: 'vendor/model-a', prices: { prompt: 1, completion: 3 } }],
  activeModel: 'main',
  maxTokensCap: 4096,
  idleLimitSeconds: 5,
  // A window of 1 refuses every body, so each 413 reports the server's estimate.
  tiers: { supporter: { window: 1, budget: 1 } },
  tokenRatio: fixture.ratio,
  tokenMargin: 0,
  turnLimitSeconds: 600,
  turnCallCap: 50,
  retentionDays: 30,
  parallelLimit: 50,
  perMinuteLimit: 1000,
  dailyCeiling: 1000,
  balanceThreshold: null
};

// Every body is refused before it goes upstream.
useFakeUpstream(status(500));

const supporter = () => {
  const user = createUser({ username: `fit-${Math.random().toString(36).slice(2, 8)}` });
  Policy.accept(Policy.AGE_GATE, user.id);
  PatreonLink.link({ userId: user.id, patreonUserId: `p-${user.id}`, tier: 'supporter', pledgeStart: null, checkedAt: new Date().toISOString() });
  return user;
};

beforeAll(() => {
  process.env.HOSTED_AI_API_KEY = 'test-upstream-key';
  process.env.HOSTED_AI_USER_SECRET = 'test-user-secret';
});

beforeEach(() => {
  migrate(db);
  Setting.set(HOSTED_AI, SETTINGS);
});

describe('the shared window fit fixture', () => {
  it('is pinned by its content hash', () => {
    expect(crypto.createHash('sha256').update(bytes).digest('hex')).toBe(FIXTURE_SHA256);
  });

  it('covers text parts, content parts, tool calls, echoed reasoning, cache_control and tools with extra keys', () => {
    const text = JSON.stringify(fixture.bodies.map((entry) => entry.body));

    for (const marker of ['"type":"text"', '"tool_calls"', '"reasoning"', '"cache_control"', '"x-client-only"', '"tools"']) {
      expect(text).toContain(marker);
    }
  });

  it.each(fixture.bodies.map((entry) => [entry.name, entry]))('estimates %s as the fixture says', async (_name, entry) => {
    const res = await request(app).post('/api/hosted-ai/chat/completions').set(authHeader(supporter())).send(entry.body);

    expect(res.status).toBe(413);
    expect(res.body).toMatchObject({ code: 'window_exceeded', estimatedPromptTokens: entry.estimate, tokenRatio: fixture.ratio });
  });
});
