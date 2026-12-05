import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'module';
import { app, request, db } from './context.js';
import { createUser, authHeader } from './helpers.js';

const require = createRequire(import.meta.url);
const Agreement = require('../src/models/Agreement');
const Review = require('../src/models/TranslationReview');
const contributorAgreement = require('../src/schema/steps/contributorAgreement');

/**
 * Translation review: reviewers per language, the queue, and the decisions on corrections.
 */

afterEach(() => {
  db.exec(`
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

const SNAPSHOT = (over = {}) => ({
  release: '1.40.0',
  languages: {
    en: {
      game: {
        'loadGame.title': { text: 'Load Game' },
        'loadGame.deleteSave': { text: 'Delete save “{{name}}”' },
        'loadGame.empty': { text: 'No saves yet' },
        'loadGame.folderSaves': { forms: { one: '{{count}} save', other: '{{count}} saves' } }
      }
    },
    qaa: {
      game: {
        'loadGame.title': { text: '[Load Game]', state: 'draft' },
        'loadGame.deleteSave': { text: '[Delete save “{{name}}”]', state: 'reviewed' },
        'loadGame.empty': { text: '[No saves yet]', state: 'needs-review' },
        ...over.qaa
      }
    },
    pl: { game: { 'loadGame.title': { text: 'Wczytaj grę', state: 'reviewed' } } },
    ...over.languages
  }
});

const api = (method, path, user, body) => {
  const req = request(app)[method](`/api/translations${path}`);
  if (user) req.set(authHeader(user));
  return body === undefined ? req.send() : req.send(body);
};
const upload = (body = SNAPSHOT()) => api('put', '/snapshot', staffAccount(), body);
const give = (user, language, actor = staffAccount()) => api('put', `/reviewers/${language}/${user.id}`, actor);
const reviewerOf = (language, over = {}) => {
  const user = person({ username: `reviewer-${++made}`, ...over });
  Review.give(user.id, language, null);
  return user;
};
const send = (user, language, key, text, extra = {}) => api('post', '/corrections', user, { language, namespace: 'game', key, text, ...extra });
const vote = (user, id) => api('put', `/corrections/${id}/vote`, user, { voted: true });
const queue = (user, language) => api('get', `/${language}/queue`, user);
const accept = (user, language, key, body) => api('post', `/${language}/strings/game/${key}/accept`, user, body);
const confirm = (user, language, key, body = {}) => api('post', `/${language}/strings/game/${key}/confirm`, user, body);
const declineAll = (user, language, key, body) => api('post', `/${language}/strings/game/${key}/decline`, user, body);
const declineOne = (user, language, id, body) => api('post', `/${language}/corrections/${id}/decline`, user, body);
const undo = (user, language, decisionId) => api('post', `/${language}/decisions/${decisionId}/undo`, user);
const accepted = (user = staffAccount()) => api('get', '/corrections/accepted', user);
const status = (id) => db.prepare('SELECT status, reason, value FROM translation_corrections WHERE id = ?').get(id);


beforeEach(async () => {
  contributorAgreement.apply(db);
  expect((await upload()).status).toBe(200);
});

/** Three pending corrections of the qaa title, with two, one and no votes. */
const threeCorrections = async () => {
  const ids = [];
  for (const text of ['[Load a Game]', '[Load the Game]', '[Open Game]']) {
    const res = await send(person(), 'qaa', 'loadGame.title', text, { note: `why ${text}` });
    expect(res.status).toBe(201);
    ids.push(res.body.data.id);
  }
  await vote(person(), ids[0]);
  await vote(person(), ids[0]);
  await vote(person(), ids[1]);
  return ids;
};

describe('the reviewer role', () => {
  it('is given, listed and removed by staff', async () => {
    const user = person();
    const staff = staffAccount();
    const given = await give(user, 'qaa', staff);
    expect(given.status).toBe(200);
    expect(given.body.data).toMatchObject({ language: 'qaa', user: { id: user.id, username: user.username }, grantedBy: { id: staff.id } });

    expect((await api('get', '/reviewers/mine', user)).body.data).toEqual({ staff: false, languages: ['qaa'] });
    expect((await api('get', '/reviewers', staffAccount())).body.data.map((row) => [row.language, row.user.id])).toEqual([['qaa', user.id]]);

    const removed = await api('delete', `/reviewers/qaa/${user.id}`, staffAccount());
    expect(removed.body.data).toEqual({ language: 'qaa', userId: user.id, removed: true });
    expect((await api('get', '/reviewers/mine', user)).body.data.languages).toEqual([]);
  });

  it('cannot be given or removed by an account that is not staff, a reviewer included', async () => {
    const reviewer = reviewerOf('qaa');
    const target = person();
    expect((await give(target, 'qaa', person())).status).toBe(403);
    expect((await give(target, 'qaa', reviewer)).status).toBe(403);
    expect((await give(target, 'qaa', null)).status).toBe(401);
    expect(Review.isReviewer(target.id, 'qaa')).toBe(false);

    expect((await api('delete', `/reviewers/qaa/${reviewer.id}`, reviewer)).status).toBe(403);
    expect((await api('delete', `/reviewers/qaa/${reviewer.id}`, person())).status).toBe(403);
    expect(Review.isReviewer(reviewer.id, 'qaa')).toBe(true);
    expect((await api('get', '/reviewers', reviewer)).status).toBe(403);
  });

  it('is refused for a language the snapshot lacks and for an unknown account', async () => {
    const unknownLanguage = await give(person(), 'fr');
    expect(unknownLanguage.status).toBe(404);
    expect(unknownLanguage.body.code).toBe('TRANSLATION_LANGUAGE_UNKNOWN');
    const unknownAccount = await api('put', '/reviewers/qaa/no-such-account', staffAccount());
    expect(unknownAccount.status).toBe(404);
    expect(unknownAccount.body).toMatchObject({ code: 'REVIEWER_ACCOUNT_UNKNOWN', params: { userId: 'no-such-account' } });
  });

  it('goes with a deleted account', async () => {
    const reviewer = reviewerOf('qaa');
    db.prepare('DELETE FROM users WHERE id = ?').run(reviewer.id);
    expect(db.prepare('SELECT COUNT(*) AS n FROM translation_reviewers').get().n).toBe(0);
  });
});

describe('the language check', () => {
  it('lets a reviewer read and decide their language and refuses them on another', async () => {
    const reviewer = reviewerOf('qaa');
    const [first] = await threeCorrections();
    const polish = (await send(person(), 'pl', 'loadGame.title', 'Wczytaj')).body.data.id;

    expect((await queue(reviewer, 'qaa')).status).toBe(200);
    const decision = await declineOne(reviewer, 'qaa', first, { reason: 'Too long' });
    expect(decision.status).toBe(200);

    const refusals = [
      await queue(reviewer, 'pl'),
      await accept(reviewer, 'pl', 'loadGame.title', { correctionId: polish }),
      await confirm(reviewer, 'pl', 'loadGame.title'),
      await declineAll(reviewer, 'pl', 'loadGame.title', { reason: 'No' }),
      await declineOne(reviewer, 'pl', polish, { reason: 'No' }),
      await undo(reviewer, 'pl', decision.body.data.decisionId),
      await queue(reviewer, 'en')
    ];
    for (const res of refusals) {
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('REVIEWER_REQUIRED');
    }
    expect(status(polish).status).toBe('pending');
  });

  it('reads a correction of another language as not found under the reviewer\'s own language', async () => {
    const reviewer = reviewerOf('qaa');
    const polish = (await send(person(), 'pl', 'loadGame.title', 'Wczytaj')).body.data.id;
    const res = await declineOne(reviewer, 'qaa', polish, { reason: 'No' });
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('CORRECTION_NOT_FOUND');
    const accepting = await accept(reviewer, 'qaa', 'loadGame.title', { correctionId: polish });
    expect(accepting.status).toBe(404);
    expect(status(polish).status).toBe('pending');

    const decision = (await declineOne(staffAccount(), 'pl', polish, { reason: 'No' })).body.data.decisionId;
    const undone = await undo(reviewer, 'qaa', decision);
    expect(undone.status).toBe(404);
    expect(undone.body.code).toBe('DECISION_NOT_FOUND');
    expect(status(polish).status).toBe('declined');
  });

  it('refuses an account with no role on every queue and decision route', async () => {
    const [first] = await threeCorrections();
    const decision = (await declineOne(staffAccount(), 'qaa', first, { reason: 'No' })).body.data.decisionId;
    const nobody = person();
    for (const language of ['qaa', 'en', 'pl']) {
      const res = await queue(nobody, language);
      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({ code: 'REVIEWER_REQUIRED', params: { language } });
    }
    const refusals = [
      await accept(nobody, 'qaa', 'loadGame.title', { correctionId: first }),
      await confirm(nobody, 'qaa', 'loadGame.empty'),
      await declineAll(nobody, 'qaa', 'loadGame.title', { reason: 'No' }),
      await declineOne(nobody, 'qaa', first, { reason: 'No' }),
      await undo(nobody, 'qaa', decision)
    ];
    for (const res of refusals) expect(res.body.code).toBe('REVIEWER_REQUIRED');
    expect(status(first).status).toBe('declined');
    expect((await queue(null, 'qaa')).status).toBe(401);
    expect((await accepted(nobody)).status).toBe(403);
    expect((await accepted(reviewerOf('qaa'))).status).toBe(403);
  });

  it('lets staff read and decide every language, English included', async () => {
    const staff = staffAccount();
    for (const language of ['en', 'qaa', 'pl']) expect((await queue(staff, language)).status).toBe(200);
    const english = (await send(person(), 'en', 'loadGame.title', 'Load a Game')).body.data.id;
    const res = await accept(staff, 'en', 'loadGame.title', { correctionId: english });
    expect(res.status).toBe(200);
    expect(status(english).status).toBe('accepted');
  });
});

describe('the queue', () => {
  it('lists strings by total votes, most first, with a needs-review string that has no correction', async () => {
    await threeCorrections();
    const other = (await send(person(), 'qaa', 'loadGame.deleteSave', '[Remove save “{{name}}”]')).body.data.id;
    for (let i = 0; i < 4; i += 1) await vote(person(), other);

    const res = await queue(reviewerOf('qaa'), 'qaa');
    expect(res.body.total).toBe(3);
    expect(res.body.data.map((row) => [row.key, row.votes, row.pending])).toEqual([
      ['loadGame.deleteSave', 4, 1],
      ['loadGame.title', 3, 3],
      ['loadGame.empty', 0, 0]
    ]);
    expect(res.body.data[2]).toMatchObject({ state: 'needs-review', corrections: [] });
  });

  it('gives each correction its author and note, which the public detail leaves out', async () => {
    const author = person();
    const id = (await send(author, 'qaa', 'loadGame.title', '[Load a Game]', { note: 'Shorter' })).body.data.id;
    const [row] = (await queue(reviewerOf('qaa'), 'qaa')).body.data.filter((item) => item.key === 'loadGame.title');
    expect(row.corrections).toEqual([expect.objectContaining({
      id, note: 'Shorter', author: { id: author.id, username: author.username }, proposed: { text: '[Load a Game]' }, votes: 0
    })]);

    const detail = await api('get', '/qaa/strings/game/loadGame.title', person());
    expect(detail.body.data.corrections[0]).not.toHaveProperty('author');
    expect(detail.body.data.corrections[0]).not.toHaveProperty('note');
  });

  it('pages like the strings list', async () => {
    await threeCorrections();
    const res = await api('get', '/qaa/queue?limit=1&offset=1', staffAccount());
    expect(res.body.total).toBe(2);
    expect(res.body.data.map((row) => row.key)).toEqual(['loadGame.empty']);
  });
});

describe('accept', () => {
  it('accepts one correction of three and declines the other two with the reason', async () => {
    const reviewer = reviewerOf('qaa');
    const [first, second, third] = await threeCorrections();
    const res = await accept(reviewer, 'qaa', 'loadGame.title', { correctionId: second, reason: 'We chose a shorter text' });
    expect(res.status).toBe(200);
    const byId = Object.fromEntries(res.body.data.corrections.map((row) => [row.id, row]));
    expect(byId[second]).toMatchObject({ status: 'accepted', reason: null, decidedBy: { id: reviewer.id }, decisionId: res.body.data.decisionId });
    expect(byId[second].decidedAt).toEqual(expect.any(String));
    for (const id of [first, third]) {
      expect(byId[id]).toMatchObject({ status: 'declined', reason: 'We chose a shorter text', decidedBy: { id: reviewer.id } });
    }
    expect((await queue(reviewer, 'qaa')).body.data.map((row) => row.key)).not.toContain('loadGame.title');
  });

  it('stores an edited text, and the author sees what they sent', async () => {
    const author = person();
    const id = (await send(author, 'qaa', 'loadGame.deleteSave', '[Remove save “{{name}}”]')).body.data.id;
    const res = await accept(reviewerOf('qaa'), 'qaa', 'loadGame.deleteSave', { correctionId: id, text: '[Delete the save “{{name}}”]' });
    expect(res.status).toBe(200);
    expect(res.body.data.corrections[0]).toMatchObject({
      proposed: { text: '[Delete the save “{{name}}”]' }, editedFrom: { text: '[Remove save “{{name}}”]' }, author: { id: author.id }
    });
    const [own] = (await api('get', '/corrections/mine', author)).body.data;
    expect(own).toMatchObject({ status: 'accepted', proposed: { text: '[Delete the save “{{name}}”]' }, editedFrom: { text: '[Remove save “{{name}}”]' } });
    expect((await accepted()).body.data).toEqual([expect.objectContaining({ id, accepted: { text: '[Delete the save “{{name}}”]' } })]);
  });

  it('refuses an edit that drops a placeholder and changes nothing', async () => {
    const id = (await send(person(), 'qaa', 'loadGame.deleteSave', '[Remove save “{{name}}”]')).body.data.id;
    const res = await accept(reviewerOf('qaa'), 'qaa', 'loadGame.deleteSave', { correctionId: id, text: '[Delete the save]' });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'CORRECTION_PLACEHOLDER_MISSING', params: { placeholder: '{{name}}' } });
    expect(status(id)).toMatchObject({ status: 'pending', value: JSON.stringify({ text: '[Remove save “{{name}}”]' }) });
  });

  it('refuses a correction as written once the English it no longer fits changed', async () => {
    const id = (await send(person(), 'qaa', 'loadGame.title', '[Load a Game]')).body.data.id;
    const changed = SNAPSHOT();
    changed.languages.en.game['loadGame.title'] = { text: 'Load “{{name}}”' };
    await upload(changed);
    const res = await accept(staffAccount(), 'qaa', 'loadGame.title', { correctionId: id });
    expect(res.body.code).toBe('CORRECTION_PLACEHOLDER_MISSING');
    expect(status(id).status).toBe('pending');
  });

  it('lets a reviewer accept a correction that they wrote', async () => {
    const reviewer = reviewerOf('qaa');
    const id = (await send(reviewer, 'qaa', 'loadGame.title', '[Load a Game]')).body.data.id;
    const res = await accept(reviewer, 'qaa', 'loadGame.title', { correctionId: id });
    expect(res.status).toBe(200);
    expect(res.body.data.corrections[0]).toMatchObject({ id, status: 'accepted', author: { id: reviewer.id }, decidedBy: { id: reviewer.id } });
  });

  it('stores the reviewer\'s own text as their correction, created and accepted at once', async () => {
    const reviewer = reviewerOf('qaa');
    const [first] = await threeCorrections();
    const res = await accept(reviewer, 'qaa', 'loadGame.title', { text: '[Load]', reason: 'Shorter still' });
    expect(res.status).toBe(200);
    expect(res.body.data.corrections.map((row) => row.status)).toEqual(['accepted', 'declined', 'declined', 'declined']);
    const [created] = res.body.data.corrections;
    expect(created).toMatchObject({ proposed: { text: '[Load]' }, author: { id: reviewer.id }, editedFrom: null });
    expect(status(first)).toMatchObject({ status: 'declined', reason: 'Shorter still' });
    expect((await api('get', '/corrections/mine', reviewer)).body.data.map((row) => row.status)).toEqual(['accepted']);
  });

  it('refuses own or edited text without a current agreement, and passes a correction as written', async () => {
    const reviewer = createUser({ username: `reviewer-${++made}` });
    Review.give(reviewer.id, 'qaa', null);
    const id = (await send(person(), 'qaa', 'loadGame.title', '[Load a Game]')).body.data.id;

    for (const body of [{ text: '[Load]' }, { correctionId: id, text: '[Load the Game]' }]) {
      const res = await accept(reviewer, 'qaa', 'loadGame.title', body);
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('AGREEMENT_REQUIRED');
    }
    expect(status(id).status).toBe('pending');

    // The correction's own text sent back is no edit.
    const asWritten = await accept(reviewer, 'qaa', 'loadGame.title', { correctionId: id, text: ' [Load a Game] ' });
    expect(asWritten.status).toBe(200);
    expect(asWritten.body.data.corrections[0]).toMatchObject({ status: 'accepted', editedFrom: null });
  });

  it('refuses a second accept on a string until the first is undone', async () => {
    const staff = staffAccount();
    const [first, second] = await threeCorrections();
    const decision = (await accept(staff, 'qaa', 'loadGame.title', { correctionId: first })).body.data.decisionId;
    const later = (await send(person(), 'qaa', 'loadGame.title', '[Begin]')).body.data.id;

    const refused = await accept(staff, 'qaa', 'loadGame.title', { correctionId: later });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'STRING_ALREADY_ACCEPTED', params: { correctionId: first, decisionId: decision } });
    expect((await confirm(staff, 'qaa', 'loadGame.title')).body.code).toBe('STRING_ALREADY_ACCEPTED');

    expect((await undo(staff, 'qaa', decision)).status).toBe(200);
    expect((await accept(staff, 'qaa', 'loadGame.title', { correctionId: second })).status).toBe(200);
  });

  it('refuses own text equal to the shown text or to a pending correction', async () => {
    const staff = staffAccount();
    const id = (await send(person(), 'qaa', 'loadGame.title', '[Load a Game]')).body.data.id;
    expect((await accept(staff, 'qaa', 'loadGame.title', { text: '[Load Game]' })).body.code).toBe('CORRECTION_UNCHANGED');
    const twin = await accept(staff, 'qaa', 'loadGame.title', { text: '[Load a Game]' });
    expect(twin.body).toMatchObject({ code: 'CORRECTION_DUPLICATE', params: { correctionId: id } });
  });

  it('shows the accepted text on the public detail and refuses a send of it', async () => {
    const id = (await send(person(), 'qaa', 'loadGame.title', '[Load a Game]')).body.data.id;
    expect((await api('get', '/qaa/strings/game/loadGame.title')).body.data.accepted).toBeNull();
    await accept(staffAccount(), 'qaa', 'loadGame.title', { correctionId: id });

    expect((await api('get', '/qaa/strings/game/loadGame.title')).body.data.accepted).toEqual({ text: '[Load a Game]' });
    const again = await send(person(), 'qaa', 'loadGame.title', '[Load a Game] ');
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ code: 'CORRECTION_DUPLICATE', params: { correctionId: id } });
  });
});

describe('decline', () => {
  it('declines every pending correction of a string with the reason', async () => {
    const reviewer = reviewerOf('qaa');
    const ids = await threeCorrections();
    const res = await declineAll(reviewer, 'qaa', 'loadGame.title', { reason: 'Keep the draft' });
    expect(res.status).toBe(200);
    expect(res.body.data.corrections.map((row) => [row.status, row.reason]).sort()).toEqual(Array(3).fill(['declined', 'Keep the draft']));
    for (const id of ids) expect(status(id).status).toBe('declined');
    const nothing = await declineAll(reviewer, 'qaa', 'loadGame.title', { reason: 'Again' });
    expect(nothing.status).toBe(409);
    expect(nothing.body.code).toBe('STRING_NOTHING_PENDING');
  });

  it('declines one correction and leaves the others pending', async () => {
    const [first, second] = await threeCorrections();
    const res = await declineOne(reviewerOf('qaa'), 'qaa', first, { reason: 'Wrong word' });
    expect(res.body.data.corrections).toEqual([expect.objectContaining({ id: first, status: 'declined', reason: 'Wrong word' })]);
    expect(status(second).status).toBe('pending');
    const again = await declineOne(staffAccount(), 'qaa', first, { reason: 'Again' });
    expect(again.body).toMatchObject({ code: 'CORRECTION_NOT_PENDING', params: { status: 'declined' } });
  });

  it('needs a reason on both routes', async () => {
    const [first] = await threeCorrections();
    const staff = staffAccount();
    for (const res of [
      await declineOne(staff, 'qaa', first, {}),
      await declineOne(staff, 'qaa', first, { reason: '   ' }),
      await declineAll(staff, 'qaa', 'loadGame.title', {})
    ]) {
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('DECISION_REASON_REQUIRED');
    }
    const long = await declineOne(staff, 'qaa', first, { reason: 'x'.repeat(501) });
    expect(long.body).toMatchObject({ code: 'DECISION_REASON_TOO_LONG', params: { count: 500 } });
    expect(status(first).status).toBe('pending');
  });
});

describe('shown text is right', () => {
  it('takes a needs-review string out of the queue, stored with no author', async () => {
    const reviewer = reviewerOf('qaa');
    const res = await confirm(reviewer, 'qaa', 'loadGame.empty');
    expect(res.status).toBe(200);
    expect(res.body.data.corrections).toEqual([expect.objectContaining({
      status: 'accepted', proposed: { text: '[No saves yet]' }, author: null, decidedBy: { id: reviewer.id, username: reviewer.username }
    })]);
    expect((await queue(reviewer, 'qaa')).body.data.map((row) => row.key)).not.toContain('loadGame.empty');
    expect((await api('get', '/corrections/mine', reviewer)).body.data).toEqual([]);
  });

  it('declines the string\'s pending corrections and needs no agreement', async () => {
    const reviewer = createUser({ username: `reviewer-${++made}` });
    Review.give(reviewer.id, 'qaa', null);
    const [first] = await threeCorrections();
    const res = await confirm(reviewer, 'qaa', 'loadGame.title');
    expect(res.status).toBe(200);
    expect(status(first)).toMatchObject({ status: 'declined', reason: null });
  });

  it('is refused on a reviewed, a missing and an English string', async () => {
    const staff = staffAccount();
    const cases = [['qaa', 'loadGame.deleteSave', 'reviewed'], ['qaa', 'loadGame.folderSaves', 'missing'], ['en', 'loadGame.title', 'source']];
    for (const [language, key, state] of cases) {
      const res = await confirm(staff, language, key);
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ code: 'STRING_NOT_REVIEWABLE', params: { state } });
    }
  });
});

describe('undo', () => {
  it('restores an accept decision: every correction pending again, the edit reverted', async () => {
    const reviewer = reviewerOf('qaa');
    const [first, second, third] = await threeCorrections();
    const decision = (await accept(reviewer, 'qaa', 'loadGame.title', { correctionId: first, text: '[Load Game now]', reason: 'No' })).body.data;
    const res = await undo(reviewer, 'qaa', decision.decisionId);
    expect(res.status).toBe(200);
    for (const id of [first, second, third]) expect(status(id)).toMatchObject({ status: 'pending', reason: null });
    expect(status(first).value).toBe(JSON.stringify({ text: '[Load a Game]' }));
    expect(res.body.data.corrections.every((row) => row.decidedBy === null && row.decisionId === null)).toBe(true);
    expect((await accepted()).body.data).toEqual([]);
    expect((await undo(reviewer, 'qaa', decision.decisionId)).body.code).toBe('DECISION_NOT_FOUND');
  });

  it('leaves a declined correction declined when its author sent a newer one, and restores the others', async () => {
    const staff = staffAccount();
    const author = person();
    const old = (await send(author, 'qaa', 'loadGame.title', '[Load a Game]')).body.data.id;
    const otherId = (await send(person(), 'qaa', 'loadGame.title', '[Open Game]')).body.data.id;
    const decision = (await declineAll(staff, 'qaa', 'loadGame.title', { reason: 'Neither' })).body.data.decisionId;
    const newer = (await send(author, 'qaa', 'loadGame.title', '[Load the Game]')).body.data.id;

    expect((await undo(staff, 'qaa', decision)).status).toBe(200);
    expect(status(old)).toMatchObject({ status: 'declined', reason: 'Neither' });
    expect(status(otherId).status).toBe('pending');
    expect(status(newer).status).toBe('pending');
  });

  it('withdraws a text the decision created', async () => {
    const staff = staffAccount();
    const own = (await accept(staff, 'qaa', 'loadGame.title', { text: '[Load]' })).body.data;
    expect((await undo(staff, 'qaa', own.decisionId)).status).toBe(200);
    expect(status(own.corrections[0].id).status).toBe('withdrawn');
    expect((await api('get', '/corrections/mine', staff)).body.data).toEqual([]);
  });

  it('lets a reviewer undo only their own decision, and staff any', async () => {
    const [first] = await threeCorrections();
    const author = reviewerOf('qaa');
    const decision = (await declineOne(author, 'qaa', first, { reason: 'No' })).body.data.decisionId;

    const refused = await undo(reviewerOf('qaa'), 'qaa', decision);
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe('DECISION_NOT_YOURS');
    expect(status(first).status).toBe('declined');

    expect((await undo(staffAccount(), 'qaa', decision)).status).toBe(200);
    expect(status(first).status).toBe('pending');
  });

  it('refuses a decision whose correction shipped', async () => {
    const staff = staffAccount();
    const id = (await send(person(), 'qaa', 'loadGame.title', '[Load a Game]')).body.data.id;
    const decision = (await accept(staff, 'qaa', 'loadGame.title', { correctionId: id })).body.data.decisionId;
    await upload(SNAPSHOT({ qaa: { 'loadGame.title': { text: '[Load a Game]', state: 'reviewed' } } }));

    const res = await undo(staff, 'qaa', decision);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('DECISION_SHIPPED');
    expect(status(id).status).toBe('shipped');
  });
});

describe('shipped', () => {
  it('ships an accepted text the snapshot holds as reviewed, and drops it from the accepted list', async () => {
    const staff = staffAccount();
    const id = (await send(person(), 'qaa', 'loadGame.title', '[Load a Game]')).body.data.id;
    await accept(staff, 'qaa', 'loadGame.title', { correctionId: id });
    expect((await accepted()).body.data).toEqual([{
      id, language: 'qaa', namespace: 'game', key: 'loadGame.title', accepted: { text: '[Load a Game]' },
      english: { text: 'Load Game' },
      author: expect.objectContaining({ id: expect.any(String) }), decidedBy: { id: staff.id, username: staff.username },
      decidedAt: expect.any(String), decisionId: expect.any(String)
    }]);

    const res = await upload(SNAPSHOT({ qaa: { 'loadGame.title': { text: '[Load a Game]', state: 'reviewed' } } }));
    expect(res.body.data.shipped).toBe(1);
    expect(db.prepare('SELECT status, shipped_release FROM translation_corrections WHERE id = ?').get(id))
      .toEqual({ status: 'shipped', shipped_release: '1.40.0' });
    expect((await accepted()).body.data).toEqual([]);
    expect((await api('get', '/qaa/strings/game/loadGame.title')).body.data).toMatchObject({ state: 'reviewed', accepted: null });
  });

  it('keeps a text accepted while the snapshot differs or has not marked it reviewed', async () => {
    const staff = staffAccount();
    const confirmed = (await confirm(staff, 'qaa', 'loadGame.empty')).body.data.corrections[0].id;
    const id = (await send(person(), 'qaa', 'loadGame.title', '[Load a Game]')).body.data.id;
    await accept(staff, 'qaa', 'loadGame.title', { correctionId: id });

    // The same snapshot again: the confirmed text is there, still marked needs-review.
    expect((await upload()).body.data.shipped).toBe(0);
    expect(status(confirmed).status).toBe('accepted');
    expect(status(id).status).toBe('accepted');
    expect((await upload(SNAPSHOT({ qaa: { 'loadGame.title': { text: '[Load a Game]', state: 'draft' } } }))).body.data.shipped).toBe(0);
    expect(status(id).status).toBe('accepted');
  });

  it('ships an English text on equality alone', async () => {
    const id = (await send(person(), 'en', 'loadGame.title', 'Load a Game')).body.data.id;
    await accept(staffAccount(), 'en', 'loadGame.title', { correctionId: id });
    const changed = SNAPSHOT();
    changed.languages.en.game['loadGame.title'] = { text: 'Load a Game' };
    expect((await upload(changed)).body.data.shipped).toBe(1);
    expect(status(id).status).toBe('shipped');
  });
});
