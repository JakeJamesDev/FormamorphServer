import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'module';
import Database from 'better-sqlite3';
import { app, request, db, migrate } from './context.js';
import { createUser, authHeader } from './helpers.js';

const require = createRequire(import.meta.url);
const Policy = require('../src/models/Policy');
const CorefContribution = require('../src/models/CorefContribution');
const { eraseUser } = require('../src/utils/eraseUser');
const { PASSAGE_MAX, NAME_MAX } = require('../src/utils/corefCorpus');
const corefEntityNames = require('../src/schema/steps/corefEntityNames');
const corefQuoteSpeakerData = require('../src/schema/steps/corefQuoteSpeakerData');

/**
 * Character Mentions contributions: a player's corrected passage, the staff queue that reviews it, and the
 * export of accepted ones in the training kit's annotation format.
 */

// The shared teardown deletes every policy; the schema seeds the age gate back.
beforeEach(() => {
  migrate(db);
});
afterEach(() => {
  db.prepare('DELETE FROM coref_contributions').run();
});

const tag = () => Math.random().toString(16).slice(2, 8);
const adult = (over = {}) => {
  const user = createUser({ username: `player-${tag()}`, ...over });
  Policy.accept(Policy.AGE_GATE, user.id);
  return user;
};
const mod = () => createUser({ username: `mod-${tag()}`, accountType: 'mod' });

const PASSAGE = 'Mira nodded. She drew a brass key. The courier waited by the door, and he frowned.';
const span = (text, word, from = 0) => {
  const start = text.indexOf(word, from);
  return [start, start + word.length];
};
const MIRA = span(PASSAGE, 'Mira');
const SHE = span(PASSAGE, 'She');
const COURIER = span(PASSAGE, 'The courier');
const HE = span(PASSAGE, 'he', COURIER[1] + 20);

/** The model merged "he" into Mira's cluster; the player says it is the courier. */
const payload = (over = {}) => ({
  worldId: 'world-harbor',
  passage: PASSAGE,
  modelId: 'small',
  modelVersion: 3,
  clusters: [[MIRA, SHE, HE], [COURIER]],
  clusterEntities: ['mira', 'courier'],
  corrections: [{ kind: 'mention', start: HE[0], end: HE[1], entityId: 'courier' }],
  ...over
});

const submit = (user, body = payload()) => {
  const req = request(app).post('/api/coref-contributions');
  if (user) req.set(authHeader(user));
  return req.send(body);
};
const queue = (user) => request(app).get('/api/coref-contributions').set(authHeader(user)).send();
const count = (user) => request(app).get('/api/coref-contributions/count').set(authHeader(user)).send();
const decide = (user, id, verdict) => request(app)
  .post(`/api/coref-contributions/${id}/${verdict}`).set(authHeader(user)).send();
const exportLines = async (user) => {
  const res = await request(app).get('/api/coref-contributions/export').set(authHeader(user)).send();
  expect(res.status).toBe(200);
  return res.text.split('\n').filter(Boolean).map((line) => JSON.parse(line));
};
const exported = async (staff, id) => (await exportLines(staff)).find((line) => line.id === `contribution-${id}`);

const row = (id) => db.prepare('SELECT * FROM coref_contributions WHERE id = ?').get(id);

/** Submit as a fresh adult, then accept as staff. */
const acceptOne = async (body) => {
  const staff = mod();
  const res = await submit(adult(), body);
  expect(res.status).toBe(201);
  expect((await decide(staff, res.body.data.id, 'accept')).status).toBe(200);
  return { staff, id: res.body.data.id };
};

describe('submitting', () => {
  it('stores a pending contribution with everything the player sent', async () => {
    const user = adult();
    const res = await submit(user);

    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ state: 'pending', replaced: false });
    const stored = row(res.body.data.id);
    expect(stored).toMatchObject({
      user_id: user.id,
      world_id: 'world-harbor',
      passage: PASSAGE,
      model_id: 'small',
      model_version: 3,
      state: 'pending',
      reviewed_by: null
    });
    expect(JSON.parse(stored.clusters)).toEqual([[MIRA, SHE, HE], [COURIER]]);
    expect(JSON.parse(stored.cluster_entities)).toEqual(['mira', 'courier']);
    expect(JSON.parse(stored.corrections)).toEqual(payload().corrections);
  });

  it('stores a non-mention correction and the queue returns it', async () => {
    const correction = { kind: 'nonMention', start: SHE[0], end: SHE[1], entityId: null };
    const { body } = await submit(adult(), payload({ corrections: [correction] }));

    expect(JSON.parse(row(body.data.id).corrections)).toEqual([correction]);
    const item = (await queue(mod())).body.data.find((entry) => entry.id === body.data.id);
    expect(item.corrections).toEqual([correction]);
  });

  it('replaces the pending row for the same account, world and passage', async () => {
    const user = adult();
    const first = await submit(user);
    const more = payload({
      corrections: [...payload().corrections, { kind: 'mention', start: SHE[0], end: SHE[1], entityId: null }]
    });

    const second = await submit(user, more);

    expect(second.status).toBe(200);
    expect(second.body.data).toMatchObject({ id: first.body.data.id, replaced: true });
    expect(db.prepare('SELECT COUNT(*) AS n FROM coref_contributions WHERE user_id = ?').get(user.id).n).toBe(1);
    expect(JSON.parse(row(first.body.data.id).corrections)).toHaveLength(2);
  });

  it('starts a new row once the earlier one was reviewed', async () => {
    const user = adult();
    const first = await submit(user);
    await decide(mod(), first.body.data.id, 'reject');

    const second = await submit(user);

    expect(second.status).toBe(201);
    expect(second.body.data.id).not.toBe(first.body.data.id);
  });

  it('keeps one row per passage for different worlds', async () => {
    const user = adult();
    await submit(user);
    const other = await submit(user, payload({ worldId: 'world-other' }));

    expect(other.status).toBe(201);
  });
});

describe('entity names', () => {
  const NAMES = { mira: 'Mira Vance', courier: 'The courier' };

  it('stores the names and the queue returns them', async () => {
    const { body } = await submit(adult(), payload({ entityNames: NAMES }));

    expect(JSON.parse(row(body.data.id).entity_names)).toEqual(NAMES);
    const item = (await queue(mod())).body.data.find((entry) => entry.id === body.data.id);
    expect(item.entityNames).toEqual(NAMES);
  });

  it('takes a submit without names', async () => {
    const res = await submit(adult());

    expect(res.status).toBe(201);
    const item = (await queue(mod())).body.data.find((entry) => entry.id === res.body.data.id);
    expect(item.entityNames).toEqual({});
  });

  it('keeps the names of entities only a correction references', async () => {
    const names = { ...NAMES, guard: 'Gate guard' };
    const { body } = await submit(adult(), payload({
      entityNames: names,
      corrections: [{ kind: 'mention', start: HE[0], end: HE[1], entityId: 'guard' }]
    }));

    expect(JSON.parse(row(body.data.id).entity_names)).toEqual(names);
  });

  it('drops names of entities the contribution does not reference', async () => {
    const { body } = await submit(adult(), payload({
      entityNames: { ...NAMES, stranger: 'Nobody here', ['__proto__']: 'x', constructor: 'y' }
    }));

    expect(JSON.parse(row(body.data.id).entity_names)).toEqual(NAMES);
  });

  it('keeps the name of an entity whose id is an object property name', async () => {
    const { body } = await submit(adult(), payload({
      clusterEntities: ['__proto__', 'courier'],
      entityNames: JSON.parse('{"__proto__": "Mira", "courier": "The courier"}')
    }));

    const item = (await queue(mod())).body.data.find((entry) => entry.id === body.data.id);
    expect(Object.entries(item.entityNames)).toEqual([['__proto__', 'Mira'], ['courier', 'The courier']]);
  });

  it('replaces the names with a replacing send', async () => {
    const user = adult();
    const first = await submit(user, payload({ entityNames: NAMES }));
    await submit(user, payload({ entityNames: { mira: 'Mira' } }));

    expect(JSON.parse(row(first.body.data.id).entity_names)).toEqual({ mira: 'Mira' });
  });

  it.each([
    ['an array', ['Mira']],
    ['a string', 'Mira'],
    ['a number', 7]
  ])('refuses a map sent as %s', async (_, entityNames) => {
    const res = await submit(adult(), payload({ entityNames }));
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/as a map/);
  });

  it.each([
    ['a number', 7],
    ['an object', { first: 'Mira' }],
    ['an empty string', '  '],
    ['an oversized string', 'M'.repeat(NAME_MAX + 1)]
  ])('refuses a referenced name that is %s', async (_, name) => {
    const res = await submit(adult(), payload({ entityNames: { ...NAMES, mira: name } }));
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/empty or too long/);
  });

  it('takes a name at the length limit', async () => {
    const res = await submit(adult(), payload({ entityNames: { mira: 'M'.repeat(NAME_MAX) } }));
    expect(res.status).toBe(201);
  });

  it('leaves the export byte-identical', async () => {
    const { staff, id } = await acceptOne(payload({ entityNames: NAMES }));
    const download = async () => (await request(app).get('/api/coref-contributions/export').set(authHeader(staff))).text;

    const withNames = await download();
    db.prepare("UPDATE coref_contributions SET entity_names = '{}' WHERE id = ?").run(id);
    const without = await download();

    expect(withNames).toContain(`contribution-${id}`);
    expect(withNames).toBe(without);
    expect(withNames).not.toContain('Mira Vance');
  });
});

describe('quote speaker data', () => {
  const KEY_LINE = span(PASSAGE, 'She drew a brass key');
  const DOOR_LINE = span(PASSAGE, 'The courier waited by the door');
  const FULL = {
    playerId: 'mira',
    cast: [
      { id: 'mira', name: 'Mira Vance', aliases: ['Mira'], strangerName: null, kind: null },
      { id: 'courier', name: 'The courier', aliases: [], strangerName: 'a courier', kind: 'unique' }
    ],
    quotes: [
      {
        start: KEY_LINE[0],
        end: KEY_LINE[1],
        speakerId: 'courier',
        rule: 'after-subject-verb',
        mention: { start: COURIER[0], end: COURIER[1] },
        firstPerson: [{ start: MIRA[0], end: MIRA[1] }]
      },
      { start: DOOR_LINE[0], end: DOOR_LINE[1], speakerId: null, rule: 'none', mention: null, firstPerson: [] }
    ],
    clientVersion: '1.9.0',
    readingVersion: 4
  };
  const refused = async (over) => {
    const res = await submit(adult(), payload(over));
    expect(res.status).toBe(400);
    return res.body.error;
  };
  const queued = async (id) => (await queue(mod())).body.data.find((entry) => entry.id === id);

  it('stores every field and the queue returns them', async () => {
    const { body } = await submit(adult(), payload(FULL));

    const stored = row(body.data.id);
    expect(stored).toMatchObject({ player_id: 'mira', client_version: '1.9.0', reading_version: 4 });
    expect(JSON.parse(stored.cast_members)).toEqual(FULL.cast);
    expect(JSON.parse(stored.quotes)).toEqual(FULL.quotes);
    expect(await queued(body.data.id)).toMatchObject({
      playerId: 'mira', cast: FULL.cast, quotes: FULL.quotes, clientVersion: '1.9.0', readingVersion: 4
    });
  });

  it('takes a submit without them and reads them back absent', async () => {
    const res = await submit(adult());

    expect(res.status).toBe(201);
    expect(row(res.body.data.id)).toMatchObject({
      player_id: null, cast_members: null, quotes: null, client_version: null, reading_version: null
    });
    expect(await queued(res.body.data.id)).toMatchObject({
      playerId: null, cast: null, quotes: null, clientVersion: null, readingVersion: null
    });
  });

  it('takes a null persona and an empty quote list', async () => {
    const { body } = await submit(adult(), payload({ playerId: null, quotes: [], cast: [] }));

    expect(await queued(body.data.id)).toMatchObject({ playerId: null, quotes: [], cast: [] });
  });

  it('takes a rule this server has not met', async () => {
    const quote = { ...FULL.quotes[0], rule: 'newer-rule' };
    expect((await submit(adult(), payload({ quotes: [quote] }))).status).toBe(201);
  });

  it('clears the fields when a replacing send omits them', async () => {
    const user = adult();
    const first = await submit(user, payload(FULL));
    await submit(user);

    expect(row(first.body.data.id)).toMatchObject({ player_id: null, cast_members: null, quotes: null, reading_version: null });
  });

  it('leaves the export byte-identical', async () => {
    const { staff, id } = await acceptOne(payload(FULL));
    const download = async () => (await request(app).get('/api/coref-contributions/export').set(authHeader(staff))).text;

    const withData = await download();
    db.prepare('UPDATE coref_contributions SET player_id = NULL, cast_members = NULL, quotes = NULL WHERE id = ?').run(id);

    expect(withData).toContain(`contribution-${id}`);
    expect(withData).toBe(await download());
  });

  const quoteWith = (over) => ({ quotes: [{ ...FULL.quotes[0], ...over }] });
  it.each([
    ['playerId', { playerId: 7 }, /playerId/],
    ['playerId length', { playerId: 'p'.repeat(201) }, /playerId/],
    ['cast not a list', { cast: {} }, /cast/],
    ['cast too long', { cast: Array.from({ length: 201 }, (_, i) => ({ ...FULL.cast[0], id: `e${i}` })) }, /cast/],
    ['cast id', { cast: [{ ...FULL.cast[0], id: '' }] }, /cast record needs an id/],
    ['cast name', { cast: [{ ...FULL.cast[0], name: 'N'.repeat(NAME_MAX + 1) }] }, /cast name/],
    ['cast aliases not a list', { cast: [{ ...FULL.cast[0], aliases: 'Mira' }] }, /aliases/],
    ['cast alias count', { cast: [{ ...FULL.cast[0], aliases: Array.from({ length: 21 }, (_, i) => `a${i}`) }] }, /aliases/],
    ['cast alias length', { cast: [{ ...FULL.cast[0], aliases: ['A'.repeat(NAME_MAX + 1)] }] }, /aliases/],
    ['cast stranger name', { cast: [{ ...FULL.cast[0], strangerName: '' }] }, /stranger name/],
    ['cast kind', { cast: [{ ...FULL.cast[0], kind: 'group' }] }, /cast kind/],
    ['quotes not a list', { quotes: 'x' }, /quotes/],
    ['quotes too long', { quotes: Array.from({ length: 501 }, () => FULL.quotes[0]) }, /quotes/],
    ['quote speakerId', quoteWith({ speakerId: 3 }), /speakerId/],
    ['quote rule shape', quoteWith({ rule: 'After Verb' }), /quote rule/],
    ['quote rule length', quoteWith({ rule: 'a'.repeat(41) }), /quote rule/],
    ['quote mention', quoteWith({ mention: { start: 0, end: 9999 } }), /quote mention/],
    ['quote firstPerson not a list', quoteWith({ firstPerson: null }), /firstPerson/],
    ['quote firstPerson count', quoteWith({ firstPerson: Array.from({ length: 51 }, () => ({ start: MIRA[0], end: MIRA[1] })) }), /firstPerson/],
    ['quote firstPerson span', quoteWith({ firstPerson: [{ start: 0, end: 9999 }] }), /firstPerson span/],
    ['clientVersion type', { clientVersion: 2 }, /clientVersion/],
    ['clientVersion length', { clientVersion: 'v'.repeat(65) }, /clientVersion/],
    ['readingVersion zero', { readingVersion: 0 }, /readingVersion/],
    ['readingVersion fraction', { readingVersion: 1.5 }, /readingVersion/]
  ])('refuses a bad %s with an error that names it', async (_, over, message) => {
    expect(await refused(over)).toMatch(message);
  });

  it('takes the fields at their bounds', async () => {
    const quote = {
      ...FULL.quotes[0],
      firstPerson: Array.from({ length: 50 }, () => ({ start: MIRA[0], end: MIRA[1] })),
      rule: 'a'.repeat(40)
    };
    const cast = [{ ...FULL.cast[0], aliases: Array.from({ length: 20 }, (_, i) => `a${i}`) }];
    const res = await submit(adult(), payload({ quotes: [quote], cast, clientVersion: 'v'.repeat(64) }));
    expect(res.status).toBe(201);
  });

  it('refuses a quote span that splits a word, a code point or leaves the passage', async () => {
    expect(await refused(quoteWith({ start: KEY_LINE[0] + 1 }))).toMatch(/quote span/);
    expect(await refused(quoteWith({ end: KEY_LINE[1] - 1 }))).toMatch(/quote span/);
    expect(await refused(quoteWith({ end: 9999 }))).toMatch(/quote span/);
    const passage = '🙂 Mira waved.';
    const emoji = {
      passage,
      clusters: [[[3, 7]]],
      clusterEntities: ['mira'],
      corrections: [{ kind: 'mention', start: 3, end: 7, entityId: 'mira' }]
    };
    const wave = { ...FULL.quotes[0], end: 7, mention: null, firstPerson: [] };
    expect((await submit(adult(), payload({ ...emoji, quotes: [{ ...wave, start: 3 }] }))).status).toBe(201);
    expect(await refused({ ...emoji, quotes: [{ ...wave, start: 1 }] })).toMatch(/quote span/);
  });

  it('refuses a mention or first-person span that splits a word', async () => {
    expect(await refused(quoteWith({ mention: { start: COURIER[0] + 1, end: COURIER[1] } }))).toMatch(/quote mention/);
    expect(await refused(quoteWith({ firstPerson: [{ start: MIRA[0], end: MIRA[1] - 1 }] }))).toMatch(/firstPerson span/);
  });
});

describe('who may submit', () => {
  it('refuses a signed-out caller', async () => {
    expect((await submit(null)).status).toBe(401);
  });

  it('refuses an account that has not confirmed its age', async () => {
    const res = await submit(createUser({ username: `minor-${tag()}` }));

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('AGE_GATE_REQUIRED');
  });

  it('refuses a suspended account', async () => {
    const res = await submit(adult({ status: 'suspended' }));

    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/suspended/);
  });

  it('refuses an account past its hourly limit', async () => {
    const user = adult();
    for (let i = 0; i < 60; i += 1) {
      expect((await submit(user, payload({ worldId: `world-${i}` }))).status).toBe(201);
    }

    const res = await submit(user, payload({ worldId: 'world-61' }));

    expect(res.status).toBe(429);
    // Another account keeps its own budget.
    expect((await submit(adult())).status).toBe(201);
  });
});

describe('what a submit must hold', () => {
  const refused = async (over) => {
    const res = await submit(adult(), payload(over));
    expect(res.status).toBe(400);
    return res.body.error;
  };

  it('caps the passage size', async () => {
    const long = `${PASSAGE} ${'x'.repeat(PASSAGE_MAX)}`;
    expect(await refused({ passage: long })).toMatch(/cannot exceed/);
  });

  it('refuses a span outside the passage', async () => {
    expect(await refused({ clusters: [[MIRA, [80, 400]], [COURIER]] })).toMatch(/outside/);
    expect(await refused({ corrections: [{ kind: 'mention', start: 5, end: 5, entityId: null }] })).toMatch(/outside/);
  });

  it('refuses a span that splits a surrogate pair', async () => {
    const passage = '🙂 Mira waved.';
    expect(await refused({ passage, clusters: [[[1, 7]]], clusterEntities: ['mira'], corrections: [] }))
      .toMatch(/outside/);
  });

  it('refuses a span that starts or ends inside a word', async () => {
    expect(await refused({ corrections: [{ kind: 'mention', start: MIRA[0], end: MIRA[1] - 1, entityId: null }] }))
      .toMatch(/outside/);
    expect(await refused({ clusters: [[[MIRA[0] + 1, MIRA[1]], SHE], [COURIER]] })).toMatch(/outside/);
  });

  it('needs one entity per cluster', async () => {
    expect(await refused({ clusterEntities: ['mira'] })).toMatch(/entity/);
  });

  it('needs at least one correction of a known kind', async () => {
    expect(await refused({ corrections: [] })).toMatch(/correction/);
    expect(await refused({ corrections: [{ kind: 'speaker', start: HE[0], end: HE[1], entityId: null }] }))
      .toMatch(/kind/);
  });

  it('refuses a non-mention that names an entity', async () => {
    expect(await refused({ corrections: [{ kind: 'nonMention', start: SHE[0], end: SHE[1], entityId: 'mira' }] }))
      .toMatch(/non-mention/);
  });

  it('needs the model id and version and the world', async () => {
    expect(await refused({ modelId: '' })).toMatch(/model/);
    expect(await refused({ modelVersion: 0 })).toMatch(/version/);
    expect(await refused({ worldId: undefined })).toMatch(/world/);
  });
});

describe('the staff queue', () => {
  it('is closed to players', async () => {
    const player = adult();
    expect((await queue(player)).status).toBe(403);
    expect((await count(player)).status).toBe(403);
    expect((await request(app).get('/api/coref-contributions/export').set(authHeader(player))).status).toBe(403);
  });

  it('lists a pending contribution with its passage, clusters and corrections', async () => {
    const user = adult();
    const { body } = await submit(user);

    const res = await queue(mod());

    expect(res.status).toBe(200);
    const item = res.body.data.find((entry) => entry.id === body.data.id);
    expect(item).toMatchObject({
      contributorUsername: user.username,
      passage: PASSAGE,
      clusters: [[MIRA, SHE, HE], [COURIER]],
      clusterEntities: ['mira', 'courier'],
      corrections: payload().corrections,
      state: 'pending'
    });
  });

  it('counts down as staff accept and reject', async () => {
    const staff = mod();
    const a = (await submit(adult())).body.data.id;
    const b = (await submit(adult())).body.data.id;
    const before = (await count(staff)).body.pending;

    const accepted = await decide(staff, a, 'accept');
    const rejected = await decide(staff, b, 'reject');

    expect(accepted.body.data).toMatchObject({ state: 'accepted', reviewedBy: staff.id, reviewerUsername: staff.username });
    expect(rejected.body.data.state).toBe('rejected');
    expect((await count(staff)).body.pending).toBe(before - 2);
    const ids = (await queue(staff)).body.data.map((entry) => entry.id);
    expect(ids).not.toContain(a);
    expect(ids).not.toContain(b);
  });

  it('reviews a contribution once', async () => {
    const staff = mod();
    const id = (await submit(adult())).body.data.id;
    await decide(staff, id, 'reject');

    expect((await decide(staff, id, 'accept')).status).toBe(404);
    expect(row(id).state).toBe('rejected');
  });
});

describe('the export', () => {
  it('writes each accepted correction applied to its clusters, and nothing else', async () => {
    const { staff, id } = await acceptOne();
    const rejected = (await submit(adult())).body.data.id;
    await decide(staff, rejected, 'reject');
    const pending = (await submit(adult())).body.data.id;

    const lines = await exportLines(staff);

    expect(lines.find((line) => line.id === `contribution-${id}`)).toEqual({
      id: `contribution-${id}`,
      text: PASSAGE,
      clusters: [[MIRA, SHE], [COURIER, HE]]
    });
    const ids = lines.map((line) => line.id);
    expect(ids).not.toContain(`contribution-${rejected}`);
    expect(ids).not.toContain(`contribution-${pending}`);
  });

  it('leaves out a mention corrected to nobody, and drops the singletons that leaves', async () => {
    // The courier's cluster names nobody, so a "nobody" correction must not join it.
    const { staff, id } = await acceptOne(payload({
      clusterEntities: ['mira', null],
      corrections: [{ kind: 'mention', start: SHE[0], end: SHE[1], entityId: null }]
    }));

    expect((await exported(staff, id)).clusters).toEqual([[MIRA, HE]]);
  });

  it('exports a non-mention exactly as a mention corrected to nobody', async () => {
    const base = { clusterEntities: ['mira', null] };
    const asNull = await acceptOne(payload({
      ...base, corrections: [{ kind: 'mention', start: SHE[0], end: SHE[1], entityId: null }]
    }));
    const asNon = await acceptOne(payload({
      ...base, worldId: 'world-non', corrections: [{ kind: 'nonMention', start: SHE[0], end: SHE[1], entityId: null }]
    }));

    const { id: _a, ...expected } = await exported(asNull.staff, asNull.id);
    const { id: _b, ...actual } = await exported(asNon.staff, asNon.id);
    expect(actual.clusters).toEqual([[MIRA, HE]]);
    expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
  });

  it('merges every cluster named the corrected entity', async () => {
    const { staff, id } = await acceptOne(payload({
      clusters: [[MIRA, HE], [SHE], [COURIER]],
      clusterEntities: ['mira', 'mira', null],
      corrections: [{ kind: 'mention', start: COURIER[0], end: COURIER[1], entityId: 'mira' }]
    }));

    expect((await exported(staff, id)).clusters).toEqual([[MIRA, SHE, COURIER, HE]]);
  });

  it('starts a new cluster for an entity no cluster is named for', async () => {
    const { staff, id } = await acceptOne(payload({
      clusters: [[MIRA, SHE, COURIER, HE]],
      clusterEntities: ['mira'],
      corrections: [
        { kind: 'mention', start: COURIER[0], end: COURIER[1], entityId: 'courier' },
        { kind: 'mention', start: HE[0], end: HE[1], entityId: 'courier' }
      ]
    }));

    expect((await exported(staff, id)).clusters).toEqual([[MIRA, SHE], [COURIER, HE]]);
  });

  it('removes every model span the corrected span overlaps', async () => {
    // The model found "courier"; the player corrected "The courier".
    const word = span(PASSAGE, 'courier');
    const { staff, id } = await acceptOne(payload({
      clusters: [[MIRA, SHE], [word, HE]],
      clusterEntities: ['mira', 'courier'],
      corrections: [{ kind: 'mention', start: COURIER[0], end: COURIER[1], entityId: 'courier' }]
    }));

    expect((await exported(staff, id)).clusters).toEqual([[MIRA, SHE], [COURIER, HE]]);
  });

  it('leaves out an accepted quote-only row without speaker data, and keeps it stored', async () => {
    const { staff, id } = await acceptOne(payload({
      corrections: [{ kind: 'quote', start: SHE[0], end: HE[1], entityId: 'courier' }]
    }));

    expect(await exported(staff, id)).toBeUndefined();
    expect(row(id).state).toBe('accepted');
  });

  it('leaves out a row whose mention correction changes no label', async () => {
    const { staff, id } = await acceptOne(payload({
      corrections: [{ kind: 'mention', start: SHE[0], end: SHE[1], entityId: 'mira' }]
    }));

    expect(await exported(staff, id)).toBeUndefined();
  });

  it('writes code-point offsets for a passage with characters outside the BMP', async () => {
    // "🙂" is two UTF-16 units and one code point, so every offset after it moves down by one.
    const passage = '🙂 Mira waved. She smiled.';
    const { staff, id } = await acceptOne({
      worldId: 'world-emoji',
      passage,
      modelId: 'big',
      modelVersion: 1,
      clusters: [[[3, 7]], [[15, 18]]],
      clusterEntities: ['mira', null],
      corrections: [{ kind: 'mention', start: 15, end: 18, entityId: 'mira' }]
    });

    expect((await exported(staff, id)).clusters).toEqual([[[2, 6], [14, 17]]]);
  });
});

describe('labels derived from quote corrections', () => {
  const TEXT = 'Mira watched the Alpha. "I warned you," she says. Mira sighs.';
  const LINE = span(TEXT, '"I warned you,"');
  const M1 = span(TEXT, 'Mira');
  const ALPHA = span(TEXT, 'the Alpha');
  const I = span(TEXT, 'I');
  const YOU = span(TEXT, 'you');
  const SHE_SAYS = span(TEXT, 'she');
  const M2 = span(TEXT, 'Mira', LINE[1]);
  const at = ([start, end]) => ({ start, end });
  const CAST = [
    { id: 'mira', name: 'Mira Vance', aliases: ['Mira'], strangerName: null, kind: null },
    { id: 'alpha', name: 'Rook', aliases: [], strangerName: 'the Alpha', kind: 'unique' },
    { id: 'pack', name: 'The pack', aliases: [], strangerName: null, kind: 'generic' }
  ];
  const quote = (over = {}) => ({
    start: LINE[0], end: LINE[1], speakerId: 'mira', rule: 'after-subject-verb',
    mention: at(SHE_SAYS), firstPerson: [at(I)], ...over
  });
  const speakerFix = (entityId, over = {}) => ({ kind: 'quote', start: LINE[0], end: LINE[1], entityId, ...over });

  /** The model put "she" in Mira's cluster and has the Alpha alone; the player says the Alpha speaks. */
  const body = (over = {}) => ({
    worldId: `world-${tag()}`,
    passage: TEXT,
    modelId: 'small',
    modelVersion: 3,
    clusters: [[M1, SHE_SAYS, M2], [ALPHA]],
    clusterEntities: ['mira', 'alpha'],
    corrections: [speakerFix('alpha')],
    playerId: 'mira',
    cast: CAST,
    quotes: [quote()],
    ...over
  });
  const clustersOf = async (over) => {
    const { staff, id } = await acceptOne(body(over));
    return (await exported(staff, id))?.clusters;
  };

  it('puts the speech-tag "she" and the quote\'s own "I" in the named speaker\'s cluster', async () => {
    expect(await clustersOf()).toEqual([[M1, M2], [ALPHA, I, SHE_SAYS]]);
  });

  it('names a whole unnamed cluster that holds the tagged mention', async () => {
    expect(await clustersOf({
      clusters: [[ALPHA, SHE_SAYS], [M1, M2]],
      clusterEntities: [null, 'mira']
    })).toEqual([[M1, M2], [ALPHA, I, SHE_SAYS]]);
  });

  it('moves only the span out of an unnamed cluster that mixes player words', async () => {
    expect(await clustersOf({
      clusters: [[ALPHA, YOU, SHE_SAYS], [M1, M2]],
      clusterEntities: [null, 'mira']
    })).toEqual([[M1, M2], [ALPHA, YOU], [I, SHE_SAYS]]);
  });

  it('judges a mixed cluster as the model gave it, before an earlier label empties it', async () => {
    const SIGHS = span(TEXT, 'Mira sighs');
    const playerLine = { start: SIGHS[0], end: SIGHS[1], speakerId: null, rule: 'before-verb', mention: at(YOU), firstPerson: [] };
    expect(await clustersOf({
      clusters: [[ALPHA, YOU, SHE_SAYS], [M1, M2]],
      clusterEntities: [null, 'mira'],
      quotes: [playerLine, quote()],
      corrections: [speakerFix('mira', { start: SIGHS[0], end: SIGHS[1] }), speakerFix('alpha')]
    })).toEqual([[M1, YOU, M2], [I, SHE_SAYS]]);
  });

  it('names no whole cluster that two speakers claim, in either quote order', async () => {
    const SIGHS = span(TEXT, 'Mira sighs');
    const keshLine = { start: SIGHS[0], end: SIGHS[1], speakerId: null, rule: 'before-verb', mention: at(M2), firstPerson: [] };
    const claimed = {
      playerId: null,
      cast: [...CAST, { id: 'kesh', name: 'Kesh', aliases: [], strangerName: null, kind: 'unique' }],
      clusters: [[ALPHA, SHE_SAYS, M2], [M1]],
      clusterEntities: [null, 'mira'],
      corrections: [speakerFix('kesh', { start: SIGHS[0], end: SIGHS[1] }), speakerFix('alpha')]
    };

    expect(await clustersOf({ ...claimed, quotes: [quote(), keshLine] })).toEqual([[I, SHE_SAYS]]);
    expect(await clustersOf({ ...claimed, quotes: [keshLine, quote()] })).toEqual([[I, SHE_SAYS]]);
  });

  it('marks the derived label that named a whole cluster in the queue', async () => {
    const { body: sent } = await submit(adult(), body({ clusters: [[ALPHA, SHE_SAYS], [M1, M2]], clusterEntities: [null, 'mira'] }));

    const item = (await queue(mod())).body.data.find((entry) => entry.id === sent.data.id);
    expect(item.derivedLabels).toEqual([
      { ...at(SHE_SAYS), entityId: 'alpha', wholeCluster: true },
      { ...at(I), entityId: 'alpha', wholeCluster: false }
    ]);
  });

  it('reads a quote\'s own "I" as the speaker\'s, not a player word', async () => {
    expect(await clustersOf({
      clusters: [[ALPHA, I], [M1, SHE_SAYS, M2]],
      clusterEntities: [null, 'mira']
    })).toEqual([[M1, M2], [ALPHA, I, SHE_SAYS]]);
  });

  it('moves only the span out of a cluster named for someone else', async () => {
    expect(await clustersOf({
      clusters: [[M1, SHE_SAYS, M2], [ALPHA]],
      clusterEntities: ['mira', null]
    })).toEqual([[M1, M2], [I, SHE_SAYS]]);
  });

  it.each(['beat', 'nearest-subject', 'earlier-quote'])('labels only the first person for the %s rule', async (rule) => {
    expect(await clustersOf({ quotes: [quote({ rule })] })).toEqual([[M1, SHE_SAYS, M2], [ALPHA, I]]);
  });

  it('labels a player word at the verb only for the player', async () => {
    const youSay = { quotes: [quote({ mention: at(YOU), firstPerson: [] })], clusters: [[M1, M2], [ALPHA]] };
    expect(await clustersOf(youSay)).toBeUndefined();
    expect(await clustersOf({ ...youSay, corrections: [speakerFix('mira')] })).toEqual([[M1, YOU, M2]]);
    // The persona's own name is a player word too.
    const named = { quotes: [quote({ mention: at(M2), firstPerson: [] })], clusters: [[M1], [ALPHA]] };
    expect(await clustersOf(named)).toBeUndefined();
  });

  it.each([
    ['a group-kind speaker', { corrections: [speakerFix('pack')] }],
    ['a null speaker', { corrections: [speakerFix(null)] }],
    ['a speaker outside the cast', { corrections: [speakerFix('stranger')] }],
    ['a non-player entity with no kind', { cast: CAST.map((r) => (r.id === 'alpha' ? { ...r, kind: null } : r)) }],
    ['a correction on another span', { corrections: [speakerFix('alpha', { start: I[0] })] }],
    ['a row without quotes', { quotes: undefined }],
    ['a row without cast', { cast: undefined }]
  ])('derives nothing from %s, so the quote-only row is left out', async (_, over) => {
    const { staff, id } = await acceptOne(body(over));

    expect(await exported(staff, id)).toBeUndefined();
    expect(row(id).state).toBe('accepted');
  });

  it('counts the last speaker fix on a quote', async () => {
    expect(await clustersOf({ corrections: [speakerFix('pack'), speakerFix('alpha')] }))
      .toEqual([[M1, M2], [ALPHA, I, SHE_SAYS]]);
    expect(await clustersOf({ corrections: [speakerFix('alpha'), speakerFix('pack')] })).toBeUndefined();
  });

  it('lets the player\'s mention or non-mention fix win on the same span', async () => {
    const mentionFix = { kind: 'mention', start: SHE_SAYS[0], end: SHE_SAYS[1], entityId: 'mira' };
    expect(await clustersOf({ corrections: [speakerFix('alpha'), mentionFix] }))
      .toEqual([[M1, SHE_SAYS, M2], [ALPHA, I]]);

    const notAMention = { kind: 'nonMention', start: SHE_SAYS[0], end: SHE_SAYS[1], entityId: null };
    expect(await clustersOf({
      clusters: [[ALPHA, SHE_SAYS], [M1, M2]],
      clusterEntities: [null, 'mira'],
      corrections: [notAMention, speakerFix('alpha')]
    })).toEqual([[M1, M2]]);
  });

  it('leaves out a row whose derived labels the model already had', async () => {
    expect(await clustersOf({ clusters: [[M1, M2], [ALPHA, I, SHE_SAYS]] })).toBeUndefined();
  });
});

describe('the no-change queue', () => {
  const reject = (user) => request(app).post('/api/coref-contributions/reject-no-change').set(authHeader(user)).send();
  const QUOTE_ONLY = { corrections: [{ kind: 'quote', start: SHE[0], end: HE[1], entityId: 'courier' }] };

  it('marks each pending row and lists its derived labels', async () => {
    const changes = (await submit(adult())).body.data.id;
    const same = (await submit(adult(), payload(QUOTE_ONLY))).body.data.id;
    const derived = (await submit(adult(), payload({
      ...QUOTE_ONLY,
      cast: [{ id: 'courier', name: 'The courier', aliases: [], strangerName: null, kind: 'unique' }],
      quotes: [{ start: SHE[0], end: HE[1], speakerId: 'mira', rule: 'before-verb', mention: { start: COURIER[0], end: COURIER[1] }, firstPerson: [{ start: SHE[0], end: SHE[1] }] }]
    }))).body.data.id;

    const items = (await queue(mod())).body.data;
    const item = (id) => items.find((entry) => entry.id === id);
    expect(item(changes)).toMatchObject({ changesLabels: true, derivedLabels: [] });
    expect(item(same)).toMatchObject({ changesLabels: false, derivedLabels: [] });
    expect(item(derived)).toMatchObject({
      changesLabels: true,
      derivedLabels: [
        { start: COURIER[0], end: COURIER[1], entityId: 'courier', wholeCluster: false },
        { start: SHE[0], end: SHE[1], entityId: 'courier', wholeCluster: false }
      ]
    });
  });

  it('counts and rejects only pending rows that change no label', async () => {
    const staff = mod();
    const changes = (await submit(adult())).body.data.id;
    const same = [
      (await submit(adult(), payload(QUOTE_ONLY))).body.data.id,
      (await submit(adult(), payload(QUOTE_ONLY))).body.data.id
    ];
    const acceptedSame = (await acceptOne(payload(QUOTE_ONLY))).id;

    expect((await count(staff)).body).toMatchObject({ pending: 3, noChange: 2 });
    const res = await reject(staff);

    expect(res.status).toBe(200);
    expect(res.body.rejected).toBe(2);
    expect(same.map((id) => row(id))).toEqual([
      expect.objectContaining({ state: 'rejected', reviewed_by: staff.id }),
      expect.objectContaining({ state: 'rejected', reviewed_by: staff.id })
    ]);
    expect(row(changes).state).toBe('pending');
    expect(row(acceptedSame).state).toBe('accepted');
    expect((await count(staff)).body).toMatchObject({ pending: 1, noChange: 0 });
    expect((await reject(staff)).body.rejected).toBe(0);
  });

  it('counts a replaced contribution by its new corrections, in both directions', async () => {
    const staff = mod();
    const player = adult();
    const id = (await submit(player)).body.data.id;
    await submit(adult());
    expect((await count(staff)).body).toMatchObject({ pending: 2, noChange: 0 });

    expect((await submit(player, payload(QUOTE_ONLY))).body.data).toMatchObject({ id, replaced: true });
    expect((await count(staff)).body).toMatchObject({ pending: 2, noChange: 1 });

    expect((await submit(player)).body.data).toMatchObject({ id, replaced: true });
    expect((await count(staff)).body).toMatchObject({ pending: 2, noChange: 0 });
  });

  it('leaves out a contribution that another process deletes during the count', async () => {
    const staff = mod();
    await submit(adult(), payload(QUOTE_ONLY));
    const gone = (await submit(adult(), payload(QUOTE_ONLY))).body.data.id;

    const readStamps = CorefContribution.pendingStamps;
    const stamps = vi.spyOn(CorefContribution, 'pendingStamps').mockImplementationOnce(() => {
      const listed = readStamps();
      db.prepare('DELETE FROM coref_contributions WHERE id = ?').run(gone);
      return listed;
    });
    try {
      const res = await count(staff);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ pending: 1, noChange: 1 });
    } finally {
      stamps.mockRestore();
    }
  });

  it('reads only the contributions it has not counted before', async () => {
    const staff = mod();
    await submit(adult(), payload(QUOTE_ONLY));
    await submit(adult());
    await count(staff);

    const read = vi.spyOn(CorefContribution, 'findByIds');
    const readAll = vi.spyOn(CorefContribution, 'pendingAll');
    try {
      expect((await count(staff)).body).toMatchObject({ pending: 2, noChange: 1 });
      expect(read).not.toHaveBeenCalled();

      const added = (await submit(adult(), payload(QUOTE_ONLY))).body.data.id;
      expect((await count(staff)).body).toMatchObject({ pending: 3, noChange: 2 });
      expect(read.mock.calls).toEqual([[[added]]]);
      expect(readAll).not.toHaveBeenCalled();
    } finally {
      read.mockRestore();
      readAll.mockRestore();
    }
  });

  it('is closed to players', async () => {
    const id = (await submit(adult(), payload(QUOTE_ONLY))).body.data.id;

    expect((await reject(adult())).status).toBe(403);
    expect(row(id).state).toBe('pending');
  });
});

describe('account deletion', () => {
  it('drops pending and rejected contributions and keeps accepted ones', async () => {
    const staff = mod();
    const user = adult();
    const pending = (await submit(user)).body.data.id;
    const accepted = (await submit(user, payload({ worldId: 'world-a' }))).body.data.id;
    const rejected = (await submit(user, payload({ worldId: 'world-b' }))).body.data.id;
    await decide(staff, accepted, 'accept');
    await decide(staff, rejected, 'reject');

    await eraseUser(user, { removeContent: true });

    expect(row(pending)).toBeUndefined();
    expect(row(accepted)).toMatchObject({ state: 'accepted', user_id: null, passage: PASSAGE });
    expect(row(rejected)).toBeUndefined();
    expect(await exported(staff, accepted)).toBeDefined();
  });
});

describe('corefQuoteSpeakerData schema step', () => {
  it('gives a deployed table null speaker-data columns, once', () => {
    const old = new Database(':memory:');
    old.exec('CREATE TABLE coref_contributions (id TEXT PRIMARY KEY)');
    old.exec("INSERT INTO coref_contributions (id) VALUES ('a')");

    expect(corefQuoteSpeakerData.apply(old)).toBe(true);
    expect(old.prepare('SELECT player_id, cast_members, quotes, client_version, reading_version FROM coref_contributions').get())
      .toEqual({ player_id: null, cast_members: null, quotes: null, client_version: null, reading_version: null });
    expect(corefQuoteSpeakerData.apply(old)).toBe(false);
    old.close();
  });
});

describe('corefEntityNames schema step', () => {
  it('gives a deployed table an empty name map per row, once', () => {
    const old = new Database(':memory:');
    old.exec('CREATE TABLE coref_contributions (id TEXT PRIMARY KEY)');
    old.exec("INSERT INTO coref_contributions (id) VALUES ('a')");

    expect(corefEntityNames.apply(old)).toBe(true);
    expect(old.prepare('SELECT entity_names FROM coref_contributions').get()).toEqual({ entity_names: '{}' });
    expect(corefEntityNames.apply(old)).toBe(false);
    old.close();
  });
});
