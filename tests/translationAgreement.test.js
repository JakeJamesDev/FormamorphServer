import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'module';
import { spawnSync } from 'child_process';
import { fileURLToPath } from 'url';
import path from 'path';
import { app, request, db, migrate, scratchDir } from './context.js';
import { createUser, authHeader } from './helpers.js';

const require = createRequire(import.meta.url);
const crypto = require('crypto');
const Database = require('better-sqlite3');
const contributorAgreement = require('../src/schema/steps/contributorAgreement');
const { publishAgreement } = require('../src/utils/publishPolicy');
const { readAgreementBody } = require('../src/utils/policyBody');
const { eraseUser } = require('../src/utils/eraseUser');
const { mergeUsers } = require('../src/utils/mergeUsers');

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/** The contributor agreement: reading it, accepting it, and the send that waits for it. */

// The suite's teardown empties the policies, so each test puts the agreement back as a boot does.
beforeEach(() => contributorAgreement.apply(db));

afterEach(() => {
  db.exec(`
    DELETE FROM translation_votes; DELETE FROM translation_corrections; DELETE FROM translation_strings;
    DELETE FROM translation_languages; DELETE FROM translation_snapshots;
  `);
});

let made = 0;
const person = (over = {}) => createUser({ username: `grantor-${++made}`, ...over });

const signed = (req, user) => (user ? req.set(authHeader(user)) : req);
const read = (user) => signed(request(app).get('/api/translations/agreement'), user).send();
const postAccept = (user, body) => signed(request(app).post('/api/translations/agreement/accept'), user).send(body);
/** Accept as a client does: read the text, then send back its version and hash. */
const accept = async (user, version = 1) => postAccept(user, { version, bodyHash: (await read(null)).body.data.bodyHash });
const send = (user, text = 'Load a Game') => signed(request(app).post('/api/translations/corrections'), user)
  .send({ language: 'en', namespace: 'game', key: 'loadGame.title', text });

/** A later agreement text, published with a new version. */
const newVersion = () => publishAgreement({ write: true, requireReaccept: true, body: `Revision ${++made}.` });

const rows = (userId) => db.prepare('SELECT * FROM agreement_acceptances WHERE user_id = ? ORDER BY version').all(userId);
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

const publishStrings = async () => {
  const res = await request(app).put('/api/translations/snapshot').set(authHeader(person({ accountType: 'mod' }))).send({
    release: '1.40.0',
    languages: { en: { game: { 'loadGame.title': { text: 'Load Game' } } } }
  });
  expect(res.status).toBe(200);
};

describe('reading the agreement', () => {
  it('gives a signed-out caller the authored text and the version', async () => {
    const res = await read(null);

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ body: readAgreementBody(), version: 1, bodyHash: sha256(readAgreementBody()), acceptance: null });
    expect(res.body.data.body).toContain('**On your Formamorph account.**');
  });

  it('adds the acceptance of a signed-in caller who has one, and only theirs', async () => {
    const [user, other] = [person(), person()];
    expect((await read(user)).body.data.acceptance).toBeNull();

    const accepted = await accept(user);

    expect(accepted.status).toBe(200);
    const { acceptance } = (await read(user)).body.data;
    expect(acceptance).toEqual({ version: 1, acceptedAt: rows(user.id)[0].accepted_at });
    expect(accepted.body.data.acceptance).toEqual(acceptance);
    expect((await read(other)).body.data.acceptance).toBeNull();
    expect((await read(null)).body.data.acceptance).toBeNull();
  });

  it('still reports an acceptance of an older version, beside the new version number', async () => {
    const user = person();
    await accept(user);

    newVersion();

    expect((await read(user)).body.data).toMatchObject({ version: 2, acceptance: { version: 1 } });
  });
});

describe('accepting', () => {
  it('is refused without a session', async () => {
    expect((await accept(null)).status).toBe(401);
  });

  it('is refused for an old version, a wrong one and a missing one, and records nothing', async () => {
    const user = person();
    newVersion();

    for (const version of [1, 3, '2', null]) {
      const res = await accept(user, version);
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ code: 'AGREEMENT_VERSION_OUTDATED', params: { version: 2 } });
    }
    expect(rows(user.id)).toEqual([]);
  });

  it('refuses the hash of a text that changed after the read, and takes the new one', async () => {
    const user = person();
    const seen = (await read(user)).body.data;

    publishAgreement({ write: true, body: 'A repaired typo.' });
    const stale = await postAccept(user, { version: seen.version, bodyHash: seen.bodyHash });
    const missing = await postAccept(user, { version: seen.version });

    for (const res of [stale, missing]) {
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ code: 'AGREEMENT_TEXT_CHANGED', params: { version: 1 } });
    }
    expect(rows(user.id)).toEqual([]);
    expect((await accept(user)).status).toBe(200);
    expect(rows(user.id)).toMatchObject([{ version: 1, body_hash: sha256('A repaired typo.') }]);
  });

  it('keeps one row per version with a hash of the accepted text, and never overwrites one', async () => {
    const user = person();
    await accept(user);
    db.prepare("UPDATE agreement_acceptances SET accepted_at = '2020-01-01T00:00:00.000Z'").run();
    // A wording fix keeps the version, so the first record must survive a second accept.
    publishAgreement({ write: true, body: 'A repaired typo.' });
    await accept(user);

    newVersion();
    await accept(user, 2);

    expect(rows(user.id)).toMatchObject([
      { version: 1, accepted_at: '2020-01-01T00:00:00.000Z', body_hash: sha256(readAgreementBody()) },
      { version: 2, body_hash: sha256((await read(null)).body.data.body) }
    ]);
  });
});

describe('the gate on a send', () => {
  beforeEach(publishStrings);

  it('refuses a send before an acceptance and passes the same send after it', async () => {
    const user = person();

    const refused = await send(user);

    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ code: 'AGREEMENT_REQUIRED', params: { version: 1 } });
    expect(db.prepare('SELECT COUNT(*) AS n FROM translation_corrections').get().n).toBe(0);
    await accept(user);
    expect((await send(user)).status).toBe(201);
  });

  it('gives staff no exemption', async () => {
    for (const accountType of ['mod', 'admin', 'dev']) {
      expect((await send(person({ accountType }))).body.code).toBe('AGREEMENT_REQUIRED');
    }
  });

  it('refuses again after the version rises, until the new version is accepted', async () => {
    const user = person();
    await accept(user);
    const first = (await send(user)).body.data;
    await request(app).post(`/api/translations/corrections/${first.id}/withdraw`).set(authHeader(user));

    newVersion();

    expect((await send(user)).body).toMatchObject({ code: 'AGREEMENT_REQUIRED', params: { version: 2 } });
    await accept(user, 2);
    expect((await send(user)).status).toBe(201);
  });

  it('keeps an acceptance when the text changes without a new version', async () => {
    const user = person();
    await accept(user);

    publishAgreement({ write: true, body: 'A repaired typo.' });

    expect((await send(user)).status).toBe(201);
  });

  it('spends none of the hourly send budget on a refused send', async () => {
    const user = person();
    for (let i = 0; i < 60; i++) expect((await send(user)).status).toBe(403);

    await accept(user);

    expect((await send(user)).status).toBe(201);
  });

  it('asks nothing of a vote, a read or a withdraw', async () => {
    const [author, reader] = [person(), person()];
    await accept(author);
    const { id } = (await send(author)).body.data;

    const voted = await request(app).put(`/api/translations/corrections/${id}/vote`).set(authHeader(reader)).send({ voted: true });
    expect(voted.status).toBe(200);
    for (const url of ['/api/translations/languages', '/api/translations/en/strings', '/api/translations/en/strings/game/loadGame.title', '/api/translations/corrections/mine']) {
      expect((await request(app).get(url).set(authHeader(reader))).status).toBe(200);
    }
    newVersion();
    expect((await request(app).post(`/api/translations/corrections/${id}/withdraw`).set(authHeader(author))).status).toBe(200);
  });
});

describe('the account that goes away', () => {
  it('leaves no acceptance row after a deletion', async () => {
    const [user, other] = [person(), person()];
    await accept(user);
    await accept(other);

    await eraseUser(user);

    expect(rows(user.id)).toEqual([]);
    expect(rows(other.id)).toHaveLength(1);
  });

  it('moves its rows to the kept account on a merge, and the kept record wins a shared version', async () => {
    const [kept, spare] = [person(), person()];
    await accept(kept);
    await accept(spare);
    db.prepare("UPDATE agreement_acceptances SET accepted_at = '2020-01-01T00:00:00.000Z' WHERE user_id = ?").run(kept.id);
    newVersion();
    await accept(spare, 2);

    await mergeUsers(spare.username, kept.username, { dryRun: false });

    expect(rows(spare.id)).toEqual([]);
    expect(rows(kept.id)).toMatchObject([{ version: 1, accepted_at: '2020-01-01T00:00:00.000Z' }, { version: 2 }]);
  });
});

describe('the seed and the publish command', () => {
  /** A database file as a boot leaves it, then holding an older text. */
  const liveDatabase = () => {
    const file = path.join(scratchDir('fms-agreement-'), 'live.db');
    const fresh = new Database(file);
    migrate(fresh);
    fresh.prepare("UPDATE policies SET body = 'Old wording.' WHERE id = 'contributor_agreement'").run();
    // A later boot leaves a stored text as it is.
    migrate(fresh);
    fresh.close();
    return file;
  };

  const run = (file, ...flags) => spawnSync(
    process.execPath,
    ['src/utils/runPublishPolicy.js', ...flags],
    { cwd: ROOT, env: { ...process.env, DB_PATH: file }, encoding: 'utf8' }
  );

  const stored = (file, id) => {
    const live = new Database(file, { readonly: true });
    const row = live.prepare('SELECT * FROM policies WHERE id = ?').get(id);
    live.close();
    return row;
  };

  it('publishes the agreement with a new version, and leaves the Privacy Policy alone', () => {
    const file = liveDatabase();
    expect(stored(file, 'contributor_agreement')).toMatchObject({ body: 'Old wording.', acceptance_version: 1 });
    const privacy = stored(file, 'privacy_policy');

    expect(run(file, '--agreement').stdout).toContain('pending acceptance_version=1');
    const result = run(file, '--agreement', '--write', '--reaccept');

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('published acceptance_version=2');
    expect(stored(file, 'contributor_agreement').body).toBe(readAgreementBody());
    expect(stored(file, 'privacy_policy')).toEqual(privacy);
  });

  it('is not a policy the admin route can write', async () => {
    const res = await request(app).put('/api/policies/contributor_agreement')
      .set(authHeader(person({ accountType: 'admin' })))
      .send({ enabled: true, title: 'Mine', body: 'Mine.' });

    expect(res.status).toBe(404);
    expect((await read(null)).body.data.body).toBe(readAgreementBody());
  });
});
