import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';
import { app, db, request } from './context.js';
import { fromAddress } from './helpers.js';

const require = createRequire(import.meta.url);
const { flushRefusedRequests } = require('../src/utils/refusedRequests');
const { networkHash } = require('../src/utils/recordSignal');

/**
 * The loose global limit: one budget per client address, and a refusal a browser can read.
 */

const BUDGET = 1000;
const SPENDER = '192.0.2.77';

const hit = (address) => fromAddress(address, request(app).get('/api/no-such-route'));

describe('global rate limit', () => {
  it('refuses a spent address with a 429 a browser can read, and no header buys a new budget', async () => {
    for (let i = 0; i < BUDGET; i += 1) {
      expect((await hit(SPENDER)).status).not.toBe(429);
    }

    const refused = await hit(SPENDER).set('Origin', 'https://formamorph.ai');
    expect(refused.status).toBe(429);
    expect(refused.headers['access-control-allow-origin']).toBe('*');
    expect(refused.headers['access-control-expose-headers']).toContain('Retry-After');
    expect(refused.headers['retry-after']).toBeDefined();

    expect((await hit(SPENDER).set('CF-Connecting-IP', '198.51.100.200')).status).toBe(429);
    expect((await hit('198.51.100.201')).status).not.toBe(429);

    // The refused-request counter sits ahead of this limit, so its 429s are counted.
    flushRefusedRequests();
    expect(db.prepare('SELECT not_found, too_many FROM refused_requests WHERE network_hash = ?').get(networkHash(SPENDER)))
      .toEqual({ not_found: BUDGET, too_many: 2 });
  }, 30_000); // 1,001 sequential requests take ~2 s alone and over 5 s under full-suite load.
});
