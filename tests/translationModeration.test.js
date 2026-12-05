import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'module';
import { app, request, db, migrate } from './context.js';
import { createUser, authHeader } from './helpers.js';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');
const Agreement = require('../src/models/Agreement');
const Review = require('../src/models/TranslationReview');
const contributorAgreement = require('../src/schema/steps/contributorAgreement');
const translationModeration = require('../src/schema/steps/translationModeration');
const { eraseUser } = require('../src/utils/eraseUser');
const { mergeUsers } = require('../src/utils/mergeUsers');

/**
 * Translation moderation and credit: flags, blocks, the credits list, account erasure, and decisions that
 * hold only for the English they were made against.
 */

afterEach(() => {
  db.exec(`
    DELETE FROM translation_flags; DELETE FROM translation_blocks; DELETE FROM translation_credits;
    DELETE FROM translation_reviewers; DELETE FROM translation_votes; DELETE FROM translation_corrections;
    DELETE FROM translation_strings; DELETE FROM translation_languages; DELETE FROM translation_snapshots;
  `);
});

let made = 0;
/** An account with no role that has accepted the agreement. */
const person = (over = {}) => {
  const user = createUser({ username: `reader-${++made}`, ...over });
  Agreement.accept(user.id);
  return user;
};
const staffAccount = () => person({ accountType: 'mod' });
const reviewerOf = (language) => {
  const user = person({ username: `reviewer-${++made}` });
  Review.give(user.id, language, null);
  return user;
};

const SNAPSHOT = (english = {}) => ({
  release: '1.40.0',
  languages: {
    en: {
      game: {
        'loadGame.title': { text: english.title || 'Load Game' },
        'loadGame.deleteSave': { text: english.deleteSave || 'Delete save “{{name}}”' },
        'loadGame.empty': { text: english.empty || 'No saves yet' }
      }
    },
    qaa: {
      game: {
        'loadGame.title': { text: '[Load Game]', state: 'draft' },
        'loadGame.deleteSave': { text: '[Delete save “{{name}}”]', state: 'reviewed' },
        'loadGame.empty': { text: '[No saves yet]', state: 'needs-review' }
      }
    },
    pl: { game: { 'loadGame.title': { text: 'Wczytaj grę', state: 'reviewed' } } }
  }
});

const api = (method, path, user, body) => {
  const req = request(app)[method](`/api/translations${path}`);
  if (user) req.set(authHeader(user));
  return body === undefined ? req.send() : req.send(body);
};
const upload = (body = SNAPSHOT()) => api('put', '/snapshot', staffAccount(), body);
const send = (user, language, key, text) => api('post', '/corrections', user, { language, namespace: 'game', key, text });
const sent = async (user, language, key, text) => {
  const res = await send(user, language, key, text);
  expect(res.status).toBe(201);
  return res.body.data.id;
};
const vote = (user, id) => api('put', `/corrections/${id}/vote`, user, { voted: true });
const accept = (user, language, key, body) => api('post', `/${language}/strings/game/${key}/accept`, user, body);
const flag = (user, language, body) => api('post', `/${language}/flags`, user, body);
const flags = (user = staffAccount()) => api('get', '/flags', user);
const block = (user, actor = staffAccount()) => api('put', `/blocks/${user.id}`, actor);
const unblock = (user, actor = staffAccount()) => api('delete', `/blocks/${user.id}`, actor);
const choose = (user, show) => api('put', '/credits/choice', user, { show });
const credits = (language) => api('get', `/${language}/credits`);
const creditNames = async (language) => (await credits(language)).body.data.map((row) => row.username);
const mine = async (user) => (await api('get', '/corrections/mine', user)).body.data;
const queue = async (language) => (await api('get', `/${language}/queue`, staffAccount())).body.data;
const acceptedList = async () => (await api('get', '/corrections/accepted', staffAccount())).body.data;
const row = (id) => db.prepare('SELECT * FROM translation_corrections WHERE id = ?').get(id);

beforeEach(async () => {
  contributorAgreement.apply(db);
  expect((await upload()).status).toBe(200);
});

describe('a flag', () => {
  it('is made by a reviewer of the language, and staff reads it with the person\'s corrections', async () => {
    const author = person();
    const id = await sent(author, 'qaa', 'loadGame.title', '[Junk]');
    const reviewer = reviewerOf('qaa');

    const made = await flag(reviewer, 'qaa', { userId: author.id, note: 'sends junk' });
    expect(made.status).toBe(200);
    expect(made.body.data).toMatchObject({ user: { id: author.id }, language: 'qaa', note: 'sends junk', flaggedBy: { id: reviewer.id } });
    // A repeat flag by the same reviewer replaces the note.
    await flag(reviewer, 'qaa', { userId: author.id, note: 'still junk' });

    const list = await flags();
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(1);
    const [entry] = list.body.data;
    expect(entry.user).toEqual({ id: author.id, username: author.username });
    expect(entry.block).toBeNull();
    expect(entry.flags.map((f) => [f.language, f.note, f.flaggedBy.id])).toEqual([['qaa', 'still junk', reviewer.id]]);
    expect(entry.corrections.map((c) => [c.id, c.status, c.proposed])).toEqual([[id, 'pending', { text: '[Junk]' }]]);
  });

  it('is refused to an account with no role and to a reviewer of another language', async () => {
    const author = person();
    await sent(author, 'qaa', 'loadGame.title', '[Junk]');
    const noRole = await flag(person(), 'qaa', { userId: author.id });
    expect(noRole.status).toBe(403);
    expect(noRole.body.code).toBe('REVIEWER_REQUIRED');
    expect((await flag(reviewerOf('pl'), 'qaa', { userId: author.id })).body.code).toBe('REVIEWER_REQUIRED');
    expect((await flag(null, 'qaa', { userId: author.id })).status).toBe(401);
    expect((await flags()).body.data).toEqual([]);
  });

  it('needs an account with a correction in the language, other than yourself', async () => {
    const reviewer = reviewerOf('qaa');
    const elsewhere = person();
    await sent(elsewhere, 'pl', 'loadGame.title', 'Wczytaj');
    await sent(reviewer, 'qaa', 'loadGame.title', '[Mine]');

    expect((await flag(reviewer, 'qaa', { userId: elsewhere.id })).body)
      .toMatchObject({ code: 'FLAG_NO_CORRECTION', params: { userId: elsewhere.id, language: 'qaa' } });
    expect((await flag(reviewer, 'qaa', { userId: 'no-such-account' })).body.code).toBe('FLAG_ACCOUNT_UNKNOWN');
    expect((await flag(reviewer, 'qaa', { userId: reviewer.id })).body.code).toBe('FLAG_SELF');
    // The role check comes first, so only staff reaches the language check.
    expect((await flag(reviewer, 'zz', { userId: elsewhere.id })).body.code).toBe('REVIEWER_REQUIRED');
    expect((await flag(staffAccount(), 'zz', { userId: elsewhere.id })).body.code).toBe('TRANSLATION_LANGUAGE_UNKNOWN');
    expect((await flags()).body.data).toEqual([]);
  });

  it('is read and cleared by staff only', async () => {
    const author = person();
    await sent(author, 'qaa', 'loadGame.title', '[Junk]');
    const reviewer = reviewerOf('qaa');
    await flag(reviewer, 'qaa', { userId: author.id });

    expect((await flags(reviewer)).status).toBe(403);
    expect((await flags(person())).status).toBe(403);
    expect((await api('delete', `/flags/${author.id}`, reviewer)).status).toBe(403);
    expect((await flags()).body.data).toHaveLength(1);

    const cleared = await api('delete', `/flags/${author.id}`, staffAccount());
    expect(cleared.body.data).toEqual({ userId: author.id, cleared: 1 });
    expect((await flags()).body.data).toEqual([]);
  });
});

describe('a block', () => {
  it('is given, listed and lifted by staff only', async () => {
    const target = person();
    const reviewer = reviewerOf('qaa');
    expect((await block(target, reviewer)).status).toBe(403);
    expect((await block(target, person())).status).toBe(403);
    expect((await api('get', '/blocks', reviewer)).status).toBe(403);
    expect((await send(target, 'qaa', 'loadGame.title', '[Still here]')).status).toBe(201);

    const staff = staffAccount();
    const given = await block(target, staff);
    expect(given.status).toBe(200);
    expect(given.body.data).toMatchObject({ user: { id: target.id }, blockedBy: { id: staff.id }, closed: 1 });
    expect((await api('get', '/blocks', staffAccount())).body.data.map((b) => b.user.id)).toEqual([target.id]);
    expect((await block({ id: 'no-such-account' })).body.code).toBe('BLOCK_ACCOUNT_UNKNOWN');

    expect((await unblock(target, reviewer)).status).toBe(403);
    expect((await api('get', '/blocks', staffAccount())).body.data).toHaveLength(1);
    expect((await unblock(target)).body.data).toEqual({ userId: target.id, unblocked: true });
    expect((await api('get', '/blocks', staffAccount())).body.data).toEqual([]);
  });

  it('refuses the person\'s sends and votes, and closes their pending corrections out of every queue', async () => {
    const target = person();
    const id = await sent(target, 'qaa', 'loadGame.title', '[Spam]');
    const other = await sent(person(), 'qaa', 'loadGame.empty', '[Nothing saved]');
    expect((await queue('qaa')).some((item) => item.corrections.some((c) => c.id === id))).toBe(true);

    expect((await block(target)).status).toBe(200);

    const refused = await send(target, 'qaa', 'loadGame.empty', '[More spam]');
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe('CORRECTION_BLOCKED');
    expect((await vote(target, other)).body.code).toBe('CORRECTION_BLOCKED');

    expect((await mine(target)).map((c) => [c.id, c.status, c.closedReason])).toEqual([[id, 'closed', 'blocked']]);
    expect((await queue('qaa')).flatMap((item) => item.corrections.map((c) => c.id))).toEqual([other]);
    expect((await api('get', '/qaa/strings/game/loadGame.title')).body.data.corrections).toEqual([]);
  });

  it('lets the person send again after an unblock, and their closed corrections stay closed', async () => {
    const target = person();
    const id = await sent(target, 'qaa', 'loadGame.title', '[Spam]');
    await block(target);
    await unblock(target);

    const again = await send(target, 'qaa', 'loadGame.title', '[Load a Game]');
    expect(again.status).toBe(201);
    expect(row(id).status).toBe('closed');
    expect(row(again.body.data.id).status).toBe('pending');
  });

  it('refuses a blocked reviewer\'s own or edited text, and lets them accept a correction as written', async () => {
    const reviewer = reviewerOf('qaa');
    const id = await sent(person(), 'qaa', 'loadGame.title', '[Load a Game]');
    await block(reviewer);

    const own = await accept(reviewer, 'qaa', 'loadGame.empty', { text: '[Nothing saved]' });
    expect(own.status).toBe(403);
    expect(own.body.code).toBe('CORRECTION_BLOCKED');
    expect((await accept(reviewer, 'qaa', 'loadGame.title', { correctionId: id, text: '[Load the Game]' })).body.code)
      .toBe('CORRECTION_BLOCKED');

    const asWritten = await accept(reviewer, 'qaa', 'loadGame.title', { correctionId: id });
    expect(asWritten.status).toBe(200);
    expect(row(id).status).toBe('accepted');
  });
});

describe('a block and the paths back to pending', () => {
  it('keeps a blocked person\'s correction closed through an undo and through a snapshot return', async () => {
    const staff = staffAccount();
    const target = person();
    const declined = await sent(target, 'qaa', 'loadGame.empty', '[Spam]');
    const declineId = (await api('post', `/qaa/corrections/${declined}/decline`, staff, { reason: 'spam' })).body.data.decisionId;
    const accepted = await sent(target, 'qaa', 'loadGame.title', '[Load a Game]');
    await accept(staff, 'qaa', 'loadGame.title', { correctionId: accepted });
    await block(target);

    const undone = await api('post', `/qaa/decisions/${declineId}/undo`, staff);
    expect(undone.status).toBe(200);
    expect(undone.body.data.corrections.map((c) => c.status)).toEqual(['closed']);
    const returned = await upload(SNAPSHOT({ title: 'Load Saved Game' }));
    expect(returned.body.data.returned).toBe(0);

    expect([declined, accepted].map((id) => [row(id).status, row(id).closed_reason])).toEqual([['closed', 'blocked'], ['closed', 'blocked']]);
    expect((await queue('qaa')).flatMap((item) => item.corrections)).toEqual([]);
  });

  it('carries a block through an account merge, closing the kept account\'s pending corrections', async () => {
    const kept = person();
    const spare = reviewerOf('qaa');
    const pending = await sent(kept, 'qaa', 'loadGame.title', '[Load a Game]');
    await flag(spare, 'qaa', { userId: kept.id });
    await block(spare);

    const summary = await mergeUsers(spare.username, kept.username, { dryRun: false });
    expect(summary).toMatchObject({ selfFlags: 1, blockClosed: 1 });
    expect(row(pending)).toMatchObject({ status: 'closed', closed_reason: 'blocked' });
    expect((await send(kept, 'qaa', 'loadGame.empty', '[Nothing saved]')).body.code).toBe('CORRECTION_BLOCKED');
    expect((await flags()).body.data).toEqual([]);
  });
});

describe('the credits list', () => {
  it('holds a name only with the choice on and an accepted or shipped correction, in any letter case order', async () => {
    const staff = staffAccount();
    const later = person({ username: 'beta-reader' });
    const first = person({ username: 'Alpha-reader' });
    const declinedOnly = person({ username: 'gamma-reader' });
    expect((await api('get', '/credits/choice', later)).body.data).toEqual({ show: false });

    const accepted = await sent(later, 'qaa', 'loadGame.title', '[Load a Game]');
    expect((await accept(staff, 'qaa', 'loadGame.title', { correctionId: accepted })).status).toBe(200);
    const shipped = await sent(first, 'en', 'loadGame.empty', 'No saves here');
    expect((await accept(staff, 'en', 'loadGame.empty', { correctionId: shipped })).status).toBe(200);
    const declined = await sent(declinedOnly, 'qaa', 'loadGame.empty', '[Nothing saved]');
    expect((await api('post', `/qaa/corrections/${declined}/decline`, staff, { reason: 'style' })).status).toBe(200);

    // The choice is off by default, so nobody is listed yet.
    expect(await creditNames('qaa')).toEqual([]);

    for (const user of [later, first, declinedOnly]) expect((await choose(user, true)).body.data).toEqual({ show: true });
    expect(await creditNames('qaa')).toEqual(['beta-reader']);
    expect(await creditNames('en')).toEqual(['Alpha-reader']);

    await upload(SNAPSHOT({ empty: 'No saves here' }));
    expect(row(shipped).status).toBe('shipped');
    const second = await sent(first, 'qaa', 'loadGame.deleteSave', '[Remove save “{{name}}”]');
    expect((await accept(staff, 'qaa', 'loadGame.deleteSave', { correctionId: second })).status).toBe(200);
    expect(await creditNames('qaa')).toEqual(['Alpha-reader', 'beta-reader']);
    expect(await creditNames('en')).toEqual(['Alpha-reader']);

    await choose(later, false);
    expect(await creditNames('qaa')).toEqual(['Alpha-reader']);
  });

  it('credits a reviewer for their own text and nobody for "shown text is right"', async () => {
    const reviewer = reviewerOf('qaa');
    await choose(reviewer, true);
    expect((await api('post', '/qaa/strings/game/loadGame.empty/confirm', reviewer, {})).status).toBe(200);
    expect(await creditNames('qaa')).toEqual([]);

    expect((await accept(reviewer, 'qaa', 'loadGame.title', { text: '[Load a Game]' })).status).toBe(200);
    expect(await creditNames('qaa')).toEqual([reviewer.username]);
  });

  it('refuses a choice that is not true or false, a choice without a session, and an unknown language', async () => {
    const user = person();
    expect((await choose(user, 'yes')).body.code).toBe('CREDIT_CHOICE_INVALID');
    expect((await api('get', '/credits/choice', user)).body.data).toEqual({ show: false });
    expect((await choose(null, true)).status).toBe(401);
    expect((await credits('zz')).body.code).toBe('TRANSLATION_LANGUAGE_UNKNOWN');
  });
});

describe('an account erasure', () => {
  const erase = (user) => eraseUser(db.prepare('SELECT * FROM users WHERE id = ?').get(user.id));

  it('deletes what ships nothing, unlinks accepted and shipped text, and removes its credit, flags and block', async () => {
    const staff = staffAccount();
    const leaving = person();
    const other = person();
    const reviewer = reviewerOf('qaa');

    const accepted = (await api('post', '/corrections', leaving, {
      language: 'qaa', namespace: 'game', key: 'loadGame.title', text: '[Load a Game]', note: 'a personal note'
    })).body.data.id;
    await accept(staff, 'qaa', 'loadGame.title', { correctionId: accepted });
    const shipped = await sent(leaving, 'en', 'loadGame.deleteSave', 'Delete the save “{{name}}”');
    await accept(staff, 'en', 'loadGame.deleteSave', { correctionId: shipped });
    await upload(SNAPSHOT({ deleteSave: 'Delete the save “{{name}}”' }));
    expect(row(shipped).status).toBe('shipped');

    const declined = await sent(leaving, 'qaa', 'loadGame.empty', '[Nothing saved]');
    await api('post', `/qaa/corrections/${declined}/decline`, staff, { reason: 'style' });
    const withdrawn = await sent(leaving, 'pl', 'loadGame.title', 'Wczytaj');
    await api('post', `/corrections/${withdrawn}/withdraw`, leaving);
    const pending = await sent(leaving, 'en', 'loadGame.empty', 'No saves here');
    await vote(other, pending);
    const othersPending = await sent(other, 'qaa', 'loadGame.empty', '[No saves]');
    await vote(leaving, othersPending);

    await choose(leaving, true);
    expect(await creditNames('qaa')).toEqual([leaving.username]);
    await flag(reviewer, 'qaa', { userId: leaving.id });
    await flag(reviewer, 'qaa', { userId: other.id, note: 'check' });
    await block(reviewer);

    await erase(leaving);
    await erase(reviewer);

    for (const id of [declined, withdrawn, pending]) expect(row(id)).toBeUndefined();
    expect(db.prepare('SELECT COUNT(*) AS n FROM translation_corrections WHERE user_id = ?').get(leaving.id).n).toBe(0);
    expect(row(accepted)).toMatchObject({ status: 'accepted', user_id: null, note: null });
    expect(row(shipped)).toMatchObject({ status: 'shipped', user_id: null });
    expect((await acceptedList()).find((item) => item.id === accepted))
      .toMatchObject({ accepted: { text: '[Load a Game]' }, author: null });

    expect(db.prepare('SELECT COUNT(*) AS n FROM translation_votes WHERE user_id = ? OR correction_id = ?').get(leaving.id, pending).n).toBe(0);
    expect(db.prepare('SELECT COUNT(*) AS n FROM translation_credits WHERE user_id = ?').get(leaving.id).n).toBe(0);
    expect(await creditNames('qaa')).toEqual([]);

    const left = (await flags()).body.data;
    expect(left.map((entry) => entry.user.id)).toEqual([other.id]);
    expect(left[0].flags.map((f) => [f.note, f.flaggedBy])).toEqual([['check', null]]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM translation_blocks WHERE user_id = ?').get(reviewer.id).n).toBe(0);
  });
});

describe('a decision and its English', () => {
  it('gives each accepted item the English of its decision', async () => {
    const staff = staffAccount();
    const id = await sent(person(), 'qaa', 'loadGame.title', '[Load a Game]');
    // The English changes after the send and before the accept: the decision holds the newer one.
    await upload(SNAPSHOT({ title: 'Load Saved Game' }));
    await accept(staff, 'qaa', 'loadGame.title', { correctionId: id });
    await api('post', '/qaa/strings/game/loadGame.empty/confirm', staff, {});
    await accept(staff, 'en', 'loadGame.deleteSave', { text: 'Delete the save “{{name}}”' });

    expect((await acceptedList()).map((item) => [item.language, item.key, item.english])).toEqual([
      ['en', 'loadGame.deleteSave', { text: 'Delete save “{{name}}”' }],
      ['qaa', 'loadGame.empty', { text: 'No saves yet' }],
      ['qaa', 'loadGame.title', { text: 'Load Saved Game' }]
    ]);
  });

  it('is undone by a snapshot whose English changed, and stays through a snapshot with the same English', async () => {
    const staff = staffAccount();
    const ids = [];
    for (const text of ['[Load a Game]', '[Load the Game]', '[Open Game]']) ids.push(await sent(person(), 'qaa', 'loadGame.title', text));
    await accept(staff, 'qaa', 'loadGame.title', { correctionId: ids[0], reason: 'closest' });
    const own = (await accept(staff, 'qaa', 'loadGame.deleteSave', { text: '[Remove save “{{name}}”]' })).body.data.corrections[0].id;

    const same = await upload(SNAPSHOT());
    expect(same.body.data.returned).toBe(0);
    expect(ids.map((id) => row(id).status)).toEqual(['accepted', 'declined', 'declined']);

    const changed = await upload(SNAPSHOT({ title: 'Load Saved Game', deleteSave: 'Delete the save “{{name}}”' }));
    expect(changed.status).toBe(200);
    expect(changed.body.data).toMatchObject({ returned: 3, olderEnglish: 3 });
    expect(ids.map((id) => row(id).status)).toEqual(['pending', 'pending', 'pending']);
    expect(row(own).status).toBe('withdrawn');
    expect(await acceptedList()).toEqual([]);

    const [item] = (await queue('qaa')).filter((entry) => entry.key === 'loadGame.title');
    expect(item.corrections.map((c) => [c.id, c.olderEnglish, c.writtenAgainst])).toEqual(
      ids.map((id) => [id, true, { text: 'Load Game' }])
    );
  });

  it('takes a stale string out of the queue once a text is accepted against its current English', async () => {
    const staff = staffAccount();
    const id = await sent(person(), 'qaa', 'loadGame.empty', '[Nothing saved]');
    // Sent before the English change and accepted after it.
    await upload(SNAPSHOT({ empty: 'Nothing saved yet' }));
    await accept(staff, 'qaa', 'loadGame.empty', { correctionId: id });
    expect((await queue('qaa')).map((item) => item.key)).not.toContain('loadGame.empty');

    await upload(SNAPSHOT({ empty: 'Nothing saved yet' }));
    expect(row(id).status).toBe('accepted');
    expect((await queue('qaa')).map((item) => item.key)).not.toContain('loadGame.empty');
  });

  it('ships an English correction the snapshot holds, and returns one whose English moved elsewhere', async () => {
    const staff = staffAccount();
    const ships = await sent(person(), 'en', 'loadGame.title', 'Load a Game');
    await accept(staff, 'en', 'loadGame.title', { correctionId: ships });
    const returns = await sent(person(), 'en', 'loadGame.empty', 'No saves here');
    await accept(staff, 'en', 'loadGame.empty', { correctionId: returns });

    const res = await upload(SNAPSHOT({ title: 'Load a Game', empty: 'Nothing saved' }));
    expect(res.body.data).toMatchObject({ shipped: 1, returned: 1 });
    expect(row(ships).status).toBe('shipped');
    expect(row(returns).status).toBe('pending');
  });
});

describe('the schema step for decisions made before it', () => {
  it('fills the English of an accept no snapshot followed, and leaves one a snapshot followed unknown', () => {
    const fresh = new Database(':memory:');
    fresh.pragma('foreign_keys = ON');
    migrate(fresh);
    fresh.exec('ALTER TABLE translation_corrections DROP COLUMN decision_english');
    fresh.prepare("INSERT INTO translation_strings (language, namespace, key, value, state, english_hash) VALUES ('en', 'game', 'loadGame.title', ?, NULL, 'h')")
      .run(JSON.stringify({ text: 'Load Game' }));
    fresh.prepare("INSERT INTO translation_snapshots (release, uploaded_by, uploaded_at) VALUES ('1.40.0', NULL, '2026-12-02T00:00:00.000Z')").run();
    const add = fresh.prepare(`
      INSERT INTO translation_corrections (id, language, namespace, key, value, english_hash, english, status, decided_at, created_at)
      VALUES (?, 'qaa', 'game', 'loadGame.title', '{"text":"[x]"}', 'h', '{"text":"Load Game"}', 'accepted', ?, '2026-12-01T00:00:00.000Z')
    `);
    add.run('after', '2026-12-03T00:00:00.000Z');
    add.run('before', '2026-12-01T12:00:00.000Z');

    expect(translationModeration.apply(fresh)).toBe(true);
    const english = (id) => fresh.prepare('SELECT decision_english FROM translation_corrections WHERE id = ?').get(id).decision_english;
    expect(english('after')).toBe(JSON.stringify({ text: 'Load Game' }));
    expect(english('before')).toBeNull();
    expect(translationModeration.apply(fresh)).toBe(false);
    fresh.close();
  });
});
