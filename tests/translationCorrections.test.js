import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'module';
import { app, request, db } from './context.js';
import { createUser, authHeader, fromAddress } from './helpers.js';

const require = createRequire(import.meta.url);
const crypto = require('crypto');
const { networkHash } = require('../src/utils/recordSignal');
const Agreement = require('../src/models/Agreement');
const contributorAgreement = require('../src/schema/steps/contributorAgreement');

/**
 * Translation corrections: the catalog snapshot staff upload, the strings people browse, and the
 * corrections and votes they send.
 */

afterEach(() => {
  db.exec(`
    DELETE FROM translation_votes; DELETE FROM translation_corrections; DELETE FROM translation_strings;
    DELETE FROM translation_languages; DELETE FROM translation_snapshots; DELETE FROM address_blocks;
  `);
});

// The suite's teardown empties the policies, so each test puts the agreement back as a boot does.
beforeEach(() => contributorAgreement.apply(db));

let made = 0;
/** An account that has accepted the agreement, as one must before it sends anything. */
const person = (over = {}) => {
  const user = createUser({ username: `reader-${++made}`, ...over });
  Agreement.accept(user.id);
  return user;
};
const staffAccount = () => person({ accountType: 'mod' });

/** The snapshot body in the spec's shape: English, the test language and a language with four plural forms. */
const SNAPSHOT = () => ({
  release: '1.40.0',
  languages: {
    en: {
      game: {
        'loadGame.title': { text: 'Load Game' },
        'loadGame.deleteSave': { text: 'Delete save “{{name}}”' },
        'loadGame.hint': { text: 'Open the <guide>guide</guide> for help' },
        'loadGame.folderSaves': { forms: { one: '{{count}} save', other: '{{count}} saves' } },
        'loadGame.cafe': { text: 'Café' }
      },
      terms: { save: { text: 'save' } }
    },
    qaa: {
      game: {
        'loadGame.title': { text: '[Load Game]', state: 'draft' },
        'loadGame.deleteSave': { text: '[Delete save “{{name}}”]', state: 'reviewed' },
        'loadGame.folderSaves': { forms: { one: '[{{count}} save]', other: '[{{count}} saves]' }, state: 'needs-review' }
      },
      terms: { save: { text: '[save]', state: 'reviewed' } }
    },
    pl: {
      game: {
        'loadGame.folderSaves': {
          forms: { one: '{{count}} zapis', few: '{{count}} zapisy', many: '{{count}} zapisów', other: '{{count}} zapisu' },
          state: 'reviewed'
        }
      }
    }
  }
});

const upload = (user, body = SNAPSHOT()) => {
  const req = request(app).put('/api/translations/snapshot');
  if (user) req.set(authHeader(user));
  return req.send(body);
};
const strings = (language, query = {}) => request(app).get(`/api/translations/${language}/strings`).query(query);
const detail = (language, namespace, key, user) => {
  const req = request(app).get(`/api/translations/${language}/strings/${namespace}/${encodeURIComponent(key)}`);
  if (user) req.set(authHeader(user));
  return req.send();
};
const send = (user, body) => {
  const req = request(app).post('/api/translations/corrections');
  if (user) req.set(authHeader(user));
  return req.send(body);
};
const withdraw = (user, id) => request(app).post(`/api/translations/corrections/${id}/withdraw`).set(authHeader(user)).send();
const vote = (user, id, voted = true) => request(app).put(`/api/translations/corrections/${id}/vote`).set(authHeader(user)).send({ voted });
const mine = (user) => request(app).get('/api/translations/corrections/mine').set(authHeader(user)).send();

const TITLE = { language: 'en', namespace: 'game', key: 'loadGame.title' };
const sendTitle = (user, text = 'Load a Game') => send(user, { ...TITLE, text });

const keysOf = (res) => res.body.data.map((row) => `${row.namespace}:${row.key}`);

describe('the snapshot upload', () => {
  beforeEach(async () => {
    expect((await upload(staffAccount())).status).toBe(200);
  });

  it('is refused to a signed-out caller and to an account that is not staff', async () => {
    expect((await upload(null)).status).toBe(401);
    const refused = await upload(person(), { ...SNAPSHOT(), release: '9.9.9' });
    expect(refused.status).toBe(403);
    expect((await request(app).get('/api/translations/languages')).body.release).toBe('1.40.0');
  });

  it('makes the strings list equal the snapshot', async () => {
    const english = await strings('en');
    expect(english.body.total).toBe(6);
    expect(english.body.data.map(({ namespace, key, english: text, current, state }) => ({ namespace, key, text, current, state })))
      .toEqual(Object.entries(SNAPSHOT().languages.en).flatMap(([namespace, keys]) => Object.entries(keys)
        .map(([key, entry]) => ({ namespace, key, text: entry, current: entry, state: null })))
        .sort((a, b) => `${a.namespace}:${a.key}`.localeCompare(`${b.namespace}:${b.key}`)));

    const test = await strings('qaa');
    const byKey = Object.fromEntries(test.body.data.map((row) => [row.key, row]));
    expect(byKey['loadGame.title']).toMatchObject({ current: { text: '[Load Game]' }, state: 'draft', english: { text: 'Load Game' } });
    expect(byKey['loadGame.folderSaves'].state).toBe('needs-review');
    expect(byKey['loadGame.hint']).toMatchObject({ current: null, state: 'missing' });
  });

  it('lists the languages with their draft flag and reviewed share', async () => {
    const res = await request(app).get('/api/translations/languages');
    expect(res.body.release).toBe('1.40.0');
    // Five English strings outside the term list: qaa reviewed one of them, pl one.
    expect(res.body.data).toEqual([
      { language: 'en', source: true, draft: false, reviewedShare: 1 },
      { language: 'pl', source: false, draft: false, reviewedShare: 0.2 },
      { language: 'qaa', source: false, draft: true, reviewedShare: 0.2 }
    ]);
  });

  it('refuses a body that breaks the shape, naming where', async () => {
    const body = SNAPSHOT();
    body.languages.qaa.game['loadGame.unknown'] = { text: 'x', state: 'draft' };
    const res = await upload(staffAccount(), body);
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'TRANSLATION_SNAPSHOT_INVALID', params: { path: 'languages.qaa.game.loadGame.unknown' } });

    const stateless = SNAPSHOT();
    delete stateless.languages.qaa.game['loadGame.title'].state;
    expect((await upload(staffAccount(), stateless)).body.params.path).toBe('languages.qaa.game.loadGame.title.state');
  });

  it('closes a pending correction whose string is gone, with the "text removed" reason', async () => {
    const author = person();
    const sent = await sendTitle(author);
    const kept = await send(author, { language: 'qaa', namespace: 'game', key: 'loadGame.deleteSave', text: '[Remove save “{{name}}”]' });

    const next = SNAPSHOT();
    delete next.languages.en.game['loadGame.title'];
    delete next.languages.qaa.game['loadGame.title'];
    const res = await upload(staffAccount(), next);
    expect(res.body.data).toMatchObject({ closed: 1, olderEnglish: 0 });

    const rows = Object.fromEntries((await mine(author)).body.data.map((row) => [row.id, row]));
    expect(rows[sent.body.data.id]).toMatchObject({ status: 'closed', closedReason: 'text-removed' });
    expect(rows[kept.body.data.id]).toMatchObject({ status: 'pending', closedReason: null });
  });

  it('closes the pending corrections of a language the snapshot no longer holds', async () => {
    const author = person();
    const sent = await send(author, { language: 'qaa', namespace: 'game', key: 'loadGame.title', text: '[Load a Game]' });
    const next = SNAPSHOT();
    delete next.languages.qaa;
    expect((await upload(staffAccount(), next)).body.data.closed).toBe(1);
    expect((await mine(author)).body.data[0]).toMatchObject({ id: sent.body.data.id, status: 'closed', closedReason: 'text-removed' });
  });

  it('does not mark a plural correction as older English when only the order of the forms changed', async () => {
    const author = person();
    await send(author, { language: 'qaa', namespace: 'game', key: 'loadGame.folderSaves', forms: { one: '[{{count}} file]', other: '[{{count}} files]' } });
    const next = SNAPSHOT();
    next.languages.en.game['loadGame.folderSaves'] = { forms: { other: '{{count}} saves', one: '{{count}} save' } };
    expect((await upload(staffAccount(), next)).body.data.olderEnglish).toBe(0);
    expect((await mine(author)).body.data[0].olderEnglish).toBe(false);
  });

  it('matches no string against an empty term', async () => {
    const next = SNAPSHOT();
    next.languages.en.terms.blank = { text: '' };
    expect((await upload(staffAccount(), next)).status).toBe(200);
    // Punctuation beside the placeholder gives an empty pattern a place to match.
    expect((await detail('en', 'game', 'loadGame.deleteSave')).body.data.terms.map((term) => term.key)).toEqual(['save']);
  });

  it('compiles a term once per snapshot, and matches the terms of the newest one', async () => {
    const BuiltIn = globalThis.RegExp;
    const compiled = [];
    globalThis.RegExp = new Proxy(BuiltIn, {
      construct: (target, args) => {
        if (String(args[0]).includes('\\p{L}')) compiled.push(args[0]);
        return new target(...args);
      }
    });
    const termsOf = async (key) => (await detail('en', 'game', key)).body.data.terms.map((term) => term.english);
    try {
      expect((await upload(staffAccount())).status).toBe(200);
      expect(await termsOf('loadGame.deleteSave')).toEqual(['save']);
      expect(await termsOf('loadGame.deleteSave')).toEqual(['save']);
      expect(await termsOf('loadGame.title')).toEqual([]);
      expect(compiled).toHaveLength(1);

      const next = SNAPSHOT();
      next.languages.en.terms.save = { text: 'load game' };
      next.languages.en.terms.guide = { text: 'guide' };
      next.languages.en.terms.keep = { text: 'save' };
      expect((await upload(staffAccount(), next)).status).toBe(200);
      expect(await termsOf('loadGame.deleteSave')).toEqual(['save']);
      expect(await termsOf('loadGame.title')).toEqual(['load game']);
      expect(await termsOf('loadGame.hint')).toEqual(['guide']);
      // "save" is in both snapshots, and an upload drops every kept pattern.
      expect(compiled).toHaveLength(4);
    } finally {
      globalThis.RegExp = BuiltIn;
    }
  });

  it('keeps a pending correction whose English changed and marks it as written against older English', async () => {
    const author = person();
    const sent = await send(author, { language: 'qaa', namespace: 'game', key: 'loadGame.title', text: '[Load a Game]' });
    expect(sent.body.data.olderEnglish).toBe(false);

    const next = SNAPSHOT();
    next.languages.en.game['loadGame.title'] = { text: 'Load Saved Game' };
    expect((await upload(staffAccount(), next)).body.data).toMatchObject({ closed: 0, olderEnglish: 1 });

    const [row] = (await mine(author)).body.data;
    expect(row).toMatchObject({ status: 'pending', olderEnglish: true, writtenAgainst: { text: 'Load Game' } });
    const shown = (await detail('qaa', 'game', 'loadGame.title')).body.data;
    expect(shown.english).toEqual({ text: 'Load Saved Game' });
    expect(shown.corrections[0]).toMatchObject({ id: sent.body.data.id, olderEnglish: true, writtenAgainst: { text: 'Load Game' } });
  });
});

describe('the strings list', () => {
  beforeEach(async () => {
    expect((await upload(staffAccount())).status).toBe(200);
  });

  it('filters by state and by pending corrections', async () => {
    expect(keysOf(await strings('qaa', { state: 'draft' }))).toEqual(['game:loadGame.title']);
    expect(keysOf(await strings('qaa', { state: 'reviewed' }))).toEqual(['game:loadGame.deleteSave', 'terms:save']);
    expect(keysOf(await strings('qaa', { state: 'needs-review' }))).toEqual(['game:loadGame.folderSaves']);
    expect(keysOf(await strings('qaa', { state: 'missing' }))).toEqual(['game:loadGame.cafe', 'game:loadGame.hint']);
    expect((await strings('qaa', { state: 'stale' })).body).toMatchObject({ code: 'TRANSLATION_STATE_INVALID', params: { state: 'stale' } });

    expect(keysOf(await strings('qaa', { pending: 'true' }))).toEqual([]);
    await send(person(), { language: 'qaa', namespace: 'game', key: 'loadGame.hint', text: 'Open the <guide>guide</guide>' });
    const pending = await strings('qaa', { pending: 'true' });
    expect(keysOf(pending)).toEqual(['game:loadGame.hint']);
    expect(pending.body.data[0].pending).toBe(1);
  });

  it('finds a string by its English text, its current text and its key', async () => {
    expect(keysOf(await strings('qaa', { q: 'load game' }))).toEqual(['game:loadGame.title']);
    expect(keysOf(await strings('qaa', { q: '[delete save' }))).toEqual(['game:loadGame.deleteSave']);
    expect(keysOf(await strings('qaa', { q: 'loadGame.hi' }))).toEqual(['game:loadGame.hint']);
    expect(keysOf(await strings('qaa', { q: '{{count}} saves' }))).toEqual(['game:loadGame.folderSaves']);
  });

  it('pages with limit and offset and gives the total', async () => {
    const page = await strings('en', { limit: 2, offset: 1 });
    expect(page.body.total).toBe(6);
    expect(keysOf(page)).toEqual(['game:loadGame.deleteSave', 'game:loadGame.folderSaves']);
  });

  it('answers an unknown language with its code', async () => {
    const res = await strings('xx');
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ code: 'TRANSLATION_LANGUAGE_UNKNOWN', params: { language: 'xx' } });
  });

  it('gives one string with its pending corrections, most votes first, and its terms, with no author or note', async () => {
    const [first, second, viewer] = [person(), person(), person()];
    const older = await send(first, { language: 'qaa', namespace: 'game', key: 'loadGame.deleteSave', text: '[Erase save “{{name}}”]', note: 'Shorter' });
    const liked = await send(second, { language: 'qaa', namespace: 'game', key: 'loadGame.deleteSave', text: '[Remove save “{{name}}”]' });
    await vote(viewer, liked.body.data.id);

    const res = await detail('qaa', 'game', 'loadGame.deleteSave', viewer);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ state: 'reviewed', current: { text: '[Delete save “{{name}}”]' }, pending: 2 });
    expect(res.body.data.terms).toEqual([{ key: 'save', english: 'save', translation: '[save]' }]);
    expect(res.body.data.corrections.map((c) => [c.id, c.votes, c.voted, c.mine])).toEqual([
      [liked.body.data.id, 1, true, false],
      [older.body.data.id, 0, false, false]
    ]);
    for (const correction of res.body.data.corrections) {
      expect(Object.keys(correction).sort()).toEqual(['createdAt', 'id', 'mine', 'olderEnglish', 'proposed', 'voted', 'votes', 'writtenAgainst']);
    }

    const own = (await detail('qaa', 'game', 'loadGame.deleteSave', first)).body.data.corrections;
    expect(own.find((c) => c.id === older.body.data.id).mine).toBe(true);
    expect((await detail('qaa', 'game', 'loadGame.nothing')).body).toMatchObject({
      code: 'TRANSLATION_STRING_UNKNOWN', params: { namespace: 'game', key: 'loadGame.nothing' }
    });
  });
});

describe('sending a correction', () => {
  beforeEach(async () => {
    expect((await upload(staffAccount())).status).toBe(200);
  });

  it('is refused without a session', async () => {
    expect((await sendTitle(null)).status).toBe(401);
    expect(db.prepare('SELECT COUNT(*) AS n FROM translation_corrections').get().n).toBe(0);
  });

  it('stores the correction as pending, with the English it was written against', async () => {
    const author = person();
    const res = await send(author, { ...TITLE, text: '  Load a Game  ', note: 'Reads better' });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      ...TITLE, proposed: { text: 'Load a Game' }, note: 'Reads better', status: 'pending', votes: 0, olderEnglish: false
    });
    const row = db.prepare('SELECT * FROM translation_corrections WHERE id = ?').get(res.body.data.id);
    expect(row.user_id).toBe(author.id);
    expect(row.english_hash).toBe(crypto.createHash('sha256').update('Load Game').digest('hex').slice(0, 16));
    expect(JSON.parse(row.english)).toEqual({ text: 'Load Game' });
  });

  it('refuses a text without one of the English placeholders, naming it', async () => {
    const res = await send(person(), { language: 'qaa', namespace: 'game', key: 'loadGame.deleteSave', text: '[Delete this save]' });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'CORRECTION_PLACEHOLDER_MISSING', params: { placeholder: '{{name}}' } });

    const tag = await send(person(), { language: 'en', namespace: 'game', key: 'loadGame.hint', text: 'Open the guide</guide> for help' });
    expect(tag.body).toMatchObject({ code: 'CORRECTION_PLACEHOLDER_MISSING', params: { placeholder: '<guide>' } });
  });

  it('refuses a plural correction without a form the language needs, naming the form', async () => {
    const key = { language: 'pl', namespace: 'game', key: 'loadGame.folderSaves' };
    const res = await send(person(), { ...key, forms: { one: '{{count}} plik', other: '{{count}} pliku' } });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'CORRECTION_FORM_MISSING', params: { form: 'few' } });

    const extra = await send(person(), { language: 'qaa', namespace: 'game', key: 'loadGame.folderSaves', forms: { one: 'a {{count}}', two: 'b {{count}}', other: 'c {{count}}' } });
    expect(extra.body).toMatchObject({ code: 'CORRECTION_UNKNOWN_FORM', params: { form: 'two' } });

    const text = await send(person(), { ...key, text: '{{count}} plików' });
    expect(text.body).toMatchObject({ code: 'CORRECTION_FORMS_REQUIRED', params: {} });

    const full = await send(person(), { ...key, forms: { one: 'jeden plik', few: '{{count}} pliki', many: '{{count}} plików', other: '{{count}} pliku' } });
    expect(full.status).toBe(201);
  });

  it('lets only the other form drop the count, and holds every other placeholder in each form', async () => {
    const key = { language: 'en', namespace: 'game', key: 'loadGame.folderSaves' };
    const noCount = await send(person(), { ...key, forms: { one: 'One save', other: 'Many saves' } });
    expect(noCount.body).toMatchObject({ code: 'CORRECTION_FORM_PLACEHOLDER_MISSING', params: { placeholder: '{{count}}', form: 'other' } });
    expect((await send(person(), { ...key, forms: { one: 'One save', other: '{{count}} saved games' } })).status).toBe(201);
  });

  it('refuses a text equal to the current text, after trimming and normalization', async () => {
    const same = await sendTitle(person(), ' Load Game ');
    expect(same.status).toBe(400);
    expect(same.body).toMatchObject({ code: 'CORRECTION_UNCHANGED', params: {} });

    const decomposed = await send(person(), { language: 'en', namespace: 'game', key: 'loadGame.cafe', text: 'Café' });
    expect(decomposed.body.code).toBe('CORRECTION_UNCHANGED');

    const translated = await send(person(), { language: 'qaa', namespace: 'game', key: 'loadGame.title', text: '[Load Game]' });
    expect(translated.body.code).toBe('CORRECTION_UNCHANGED');
  });

  it('refuses a second pending correction of one account, and a text another person already sent', async () => {
    const [author, other] = [person(), person()];
    const first = await sendTitle(author);
    const again = await sendTitle(author, 'Open a Game');
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ code: 'CORRECTION_ALREADY_PENDING', params: { correctionId: first.body.data.id } });

    const twin = await sendTitle(other, 'Load a Game ');
    expect(twin.status).toBe(409);
    expect(twin.body).toMatchObject({ code: 'CORRECTION_DUPLICATE', params: { correctionId: first.body.data.id } });
  });

  it('refuses a text or a note past its length, with the limit', async () => {
    const { TEXT_MAX, NOTE_MAX } = require('../src/utils/translationText');
    expect((await sendTitle(person(), 'a'.repeat(TEXT_MAX + 1))).body).toMatchObject({ code: 'CORRECTION_TOO_LONG', params: { count: TEXT_MAX } });
    expect((await send(person(), { ...TITLE, text: 'Load a Game', note: 'n'.repeat(NOTE_MAX + 1) })).body)
      .toMatchObject({ code: 'CORRECTION_NOTE_TOO_LONG', params: { count: NOTE_MAX } });
    expect((await sendTitle(person(), 'a'.repeat(TEXT_MAX))).status).toBe(201);
  });

  it('refuses an unknown language or string with its code', async () => {
    expect((await send(person(), { ...TITLE, language: 'xx', text: 'x' })).body)
      .toMatchObject({ code: 'TRANSLATION_LANGUAGE_UNKNOWN', params: { language: 'xx' } });
    expect((await send(person(), { ...TITLE, key: 'loadGame.none', text: 'x' })).body)
      .toMatchObject({ code: 'TRANSLATION_STRING_UNKNOWN', params: { namespace: 'game', key: 'loadGame.none' } });
  });

  it('gives the limiter refusal past the hourly limit, per account, staff included', async () => {
    const author = staffAccount();
    for (let i = 0; i < 60; i += 1) {
      const res = await sendTitle(author, `Load Game ${i}`);
      expect(res.status).toBe(201);
      expect((await withdraw(author, res.body.data.id)).status).toBe(200);
    }
    const refused = await sendTitle(author, 'Load Game 61');
    expect(refused.status).toBe(429);
    expect(refused.body).toMatchObject({ code: 'CORRECTION_RATE_LIMITED', params: {} });
    expect((await sendTitle(person(), 'Load Game 61')).status).toBe(201);
  });

  it('is refused from a paused network', async () => {
    const address = '198.51.100.77';
    db.prepare(`
      INSERT INTO address_blocks (pause_id, address_hash, created_at, expires_at) VALUES ('pause-1', ?, ?, ?)
    `).run(networkHash(address), new Date().toISOString(), new Date(Date.now() + 86400000).toISOString());

    const res = await fromAddress(address, request(app).post('/api/translations/corrections').set(authHeader(person()))).send({ ...TITLE, text: 'Load a Game' });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('ADDRESS_BLOCKED');
    expect((await fromAddress('198.51.100.78', request(app).post('/api/translations/corrections').set(authHeader(person()))).send({ ...TITLE, text: 'Load a Game' })).status).toBe(201);
  });
});

describe('votes', () => {
  let correction;
  let author;
  beforeEach(async () => {
    expect((await upload(staffAccount())).status).toBe(200);
    author = person();
    correction = (await sendTitle(author)).body.data;
  });

  it('counts one vote per account, and taking it back lowers the count', async () => {
    const voter = person();
    expect((await vote(voter, correction.id)).body.data).toEqual({ id: correction.id, votes: 1, voted: true });
    expect((await vote(voter, correction.id)).body.data.votes).toBe(1);
    expect((await vote(person(), correction.id)).body.data.votes).toBe(2);
    expect((await vote(voter, correction.id, false)).body.data).toEqual({ id: correction.id, votes: 1, voted: false });
    expect((await mine(author)).body.data[0].votes).toBe(1);
  });

  it('lets one account vote for two corrections of one string', async () => {
    const rival = (await sendTitle(person(), 'Open a Game')).body.data;
    const voter = person();
    expect((await vote(voter, correction.id)).body.data.votes).toBe(1);
    expect((await vote(voter, rival.id)).body.data.votes).toBe(1);
  });

  it('refuses a vote body that is not true or false, and a signed-out vote', async () => {
    const res = await vote(person(), correction.id, 'false');
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'CORRECTION_VOTE_INVALID', params: {} });
    expect((await request(app).put(`/api/translations/corrections/${correction.id}/vote`).send({ voted: true })).status).toBe(401);
    expect(db.prepare('SELECT COUNT(*) AS n FROM translation_votes').get().n).toBe(0);
  });

  it('refuses a vote on your own correction', async () => {
    const res = await vote(author, correction.id);
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'CORRECTION_OWN_VOTE', params: {} });
    expect(db.prepare('SELECT COUNT(*) AS n FROM translation_votes').get().n).toBe(0);
  });

  it('drops a vote that an account merge turns into a vote on your own correction', async () => {
    const { mergeUsers } = require('../src/utils/mergeUsers');
    const spare = person();
    const other = (await send(spare, { language: 'qaa', namespace: 'game', key: 'loadGame.title', text: '[Open Game]' })).body.data;
    await vote(spare, correction.id);
    await vote(author, other.id);

    const summary = await mergeUsers(spare.username, author.username, { dryRun: false });
    expect(summary.selfVotes).toBe(2);
    expect(db.prepare('SELECT COUNT(*) AS n FROM translation_votes').get().n).toBe(0);
    expect((await mine(author)).body.data.map((row) => row.id).sort()).toEqual([correction.id, other.id].sort());
  });

  it('refuses a vote on a correction that is not pending, and on one that does not exist', async () => {
    await withdraw(author, correction.id);
    const res = await vote(person(), correction.id);
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'CORRECTION_NOT_PENDING', params: { status: 'withdrawn' } });
    expect((await vote(person(), 'no-such-id')).body).toMatchObject({ code: 'CORRECTION_NOT_FOUND' });
  });
});

describe('withdraw and my corrections', () => {
  beforeEach(async () => {
    expect((await upload(staffAccount())).status).toBe(200);
  });

  it('lets a person withdraw their own pending correction, and leaves it out of their list', async () => {
    const author = person();
    const kept = await send(author, { language: 'qaa', namespace: 'game', key: 'loadGame.title', text: '[Open Game]' });
    const gone = await sendTitle(author);
    const res = await withdraw(author, gone.body.data.id);
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('withdrawn');
    expect((await mine(author)).body.data.map((row) => row.id)).toEqual([kept.body.data.id]);

    const again = await withdraw(author, gone.body.data.id);
    expect(again.status).toBe(409);
    expect(again.body.params).toEqual({ status: 'withdrawn' });
  });

  it('refuses a signed-out withdraw and a signed-out list', async () => {
    const sent = await sendTitle(person());
    expect((await request(app).post(`/api/translations/corrections/${sent.body.data.id}/withdraw`).send()).status).toBe(401);
    expect((await request(app).get('/api/translations/corrections/mine').send()).status).toBe(401);
    expect(db.prepare('SELECT status FROM translation_corrections WHERE id = ?').get(sent.body.data.id).status).toBe('pending');
  });

  it("refuses to withdraw another person's correction", async () => {
    const sent = await sendTitle(person());
    const res = await withdraw(person(), sent.body.data.id);
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'CORRECTION_NOT_YOURS', params: {} });
    expect(db.prepare('SELECT status FROM translation_corrections WHERE id = ?').get(sent.body.data.id).status).toBe('pending');
  });

  it("lists only the caller's corrections, with the reason only on a declined one", async () => {
    const [author, other] = [person(), person()];
    const declined = await sendTitle(author);
    await send(other, { language: 'qaa', namespace: 'game', key: 'loadGame.title', text: '[Open Game]' });
    db.prepare("UPDATE translation_corrections SET status = 'declined', reason = 'Keep the title short' WHERE id = ?").run(declined.body.data.id);
    const pending = await send(author, { language: 'qaa', namespace: 'game', key: 'loadGame.title', text: '[Begin Game]' });
    db.prepare("UPDATE translation_corrections SET reason = 'stray' WHERE id = ?").run(pending.body.data.id);

    const rows = Object.fromEntries((await mine(author)).body.data.map((row) => [row.id, row]));
    expect(Object.keys(rows)).toHaveLength(2);
    expect(rows[declined.body.data.id]).toMatchObject({ status: 'declined', reason: 'Keep the title short' });
    expect(rows[pending.body.data.id]).toMatchObject({ status: 'pending', reason: null });
  });
});
