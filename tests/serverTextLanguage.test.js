import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'module';
import path from 'path';
import { app, request, db, Event, sweepEvents } from './context.js';
import { createUser, authHeader, worldPayload, fromItsOwnAddress } from './helpers.js';

/**
 * Mail and inbox notices pick their language: the account language, then the request language, then
 * English. A key the language lacks falls back to English. The `qaa` and `qab` test catalogs hold a few
 * keys each, so every other key reads in English.
 */

const require = createRequire(import.meta.url);
const { setMailTransport, resetMailTransport, captureTransport } = require('../src/utils/mail');
const { setCatalogRoots, resetCatalogRoots, DEFAULT_ROOTS, text } = require('../src/utils/serverText');
const { announceResults } = require('../src/utils/sweepEvents');

const TEST_ROOT = path.resolve('tests/fixtures/serverLocales');

let mail;

beforeAll(() => setCatalogRoots([TEST_ROOT, ...DEFAULT_ROOTS]));
afterAll(() => resetCatalogRoots());

beforeEach(() => {
  mail = captureTransport();
  setMailTransport(mail);
});

afterEach(() => {
  resetMailTransport();
  db.exec('DELETE FROM account_tokens');
});

let named = 0;
const name = (prefix) => `${prefix}-${(named += 1)}`;

const setAccountLanguage = (user, language) =>
  db.prepare('UPDATE users SET language = ? WHERE id = ?').run(language, user.id);

const withLanguage = (req, header) => (header ? req.set('Accept-Language', header) : req);

const ENGLISH_VERIFY_NOTE = "The link works once. If you didn't ask for it, ignore this mail.";

describe('account mail language', () => {
  /** A signed-in account asks for its verification mail again, from a request in `header`. */
  const resendFrom = async (accountLanguage, header) => {
    const user = createUser({ username: name('resend') });
    db.prepare('UPDATE users SET email = ? WHERE id = ?').run(`${user.username}@example.test`, user.id);
    if (accountLanguage) setAccountLanguage(user, accountLanguage);
    await fromItsOwnAddress(withLanguage(request(app).post('/api/auth/resend-verification').set(authHeader(user)), header));
    return mail.messages[0];
  };

  it('writes in the account language over the request language', async () => {
    const sent = await resendFrom('qaa', 'qab');

    expect(sent.subject).toBe('QAA verify subject');
  });

  it('writes in the request language when the account has none', async () => {
    const sent = await resendFrom(null, 'qab');

    expect(sent.subject).toBe('QAB verify subject');
  });

  it('writes in the request language when the account language has no catalog', async () => {
    const sent = await resendFrom('qac', 'qab');

    expect(sent.subject).toBe('QAB verify subject');
  });

  it('writes in English with neither', async () => {
    const sent = await resendFrom(null, null);

    expect(sent.subject).toBe('Verify your Formamorph email address');
  });

  it('falls back to English for each key the language lacks', async () => {
    const sent = await resendFrom('qaa', null);

    expect(sent.text).toMatch(/^QAA verify lead\n\n.+\n\nThe link works once\. If you didn't ask for it, ignore this mail\.$/);
    expect(sent.html).toContain('>QAA verify button</a>');
    expect(sent.html).toContain(`<p style="margin:0 0 24px;">${ENGLISH_VERIFY_NOTE}</p>`);
    expect(sent.html).toContain('>Button not working? Paste this link into your browser:</p>');
  });

  it('reads the first request tag, a regional one as its base language', async () => {
    const sent = await resendFrom(null, 'qab-zz, qaa;q=0.9');

    expect(sent.subject).toBe('QAB verify subject');
  });

  it('writes the registration mail in the request language', async () => {
    await fromItsOwnAddress(request(app).post('/api/auth/register').set('Accept-Language', 'qab')
      .send({ username: name('register'), password: 'password123', email: `${name('register')}@example.test` }));

    expect(mail.messages[0].subject).toBe('QAB verify subject');
  });

  it('writes the reset mail in the account language, then the request language', async () => {
    const user = createUser({ username: name('reset') });
    db.prepare('UPDATE users SET email = ?, email_verified_at = ? WHERE id = ?')
      .run(`${user.username}@example.test`, new Date().toISOString(), user.id);
    const ask = () => fromItsOwnAddress(request(app).post('/api/auth/request-password-reset')
      .set('Accept-Language', 'qab').send({ account: user.username }));

    await ask();
    setAccountLanguage(user, 'qaa');
    await ask();

    // qaa has no reset text, so the account language reads every key in English.
    expect(mail.messages.map((sent) => sent.subject)).toEqual(['QAB reset subject', 'Reset your Formamorph password']);
  });
});

const inbox = async (user, header) =>
  (await withLanguage(request(app).get('/api/messages').set(authHeader(user)), header)).body.data;

describe('report notice language', () => {
  const resolvedReport = async (accountLanguage) => {
    const author = createUser({ username: name('author') });
    const reporter = createUser({ username: name('reporter') });
    if (accountLanguage) setAccountLanguage(reporter, accountLanguage);
    const mod = createUser({ username: name('mod'), accountType: 'mod' });
    const id = (await request(app).post('/api/worlds').set(authHeader(author))
      .send(worldPayload({ name: 'Sedge Landing' }))).body.data.id;
    await request(app).post('/api/reports').set(authHeader(reporter)).send({ targetKind: 'listing', targetId: id, category: 'stolen' });
    // The staff request's own language must not reach the reporter.
    await request(app).post('/api/reports/resolve').set(authHeader(mod)).set('Accept-Language', 'qab')
      .send({ targetKind: 'listing', targetId: id, outcome: 'actioned', note: 'Staff note.' });
    return reporter;
  };

  it('reads in the reporter account language, with the staff note as written', async () => {
    const reporter = await resolvedReport('qaa');

    const [notice] = await inbox(reporter, 'qab');
    expect(notice).toMatchObject({
      subject: 'QAA report actioned',
      body: 'QAA thanks for QAA listing «Sedge Landing».\n\nStaff note.'
    });
  });

  it('reads in the reader request language when the account has none, English for missing keys', async () => {
    const reporter = await resolvedReport(null);

    const [notice] = await inbox(reporter, 'qab');
    expect(notice).toMatchObject({
      subject: 'QAB report actioned',
      body: 'Thank you for reporting the listing "Sedge Landing". We reviewed it and took action.\n\nStaff note.'
    });
  });
});

describe('event notice language', () => {
  const contest = ({ endsIn = 3600000 } = {}) => Event.create({
    type: 'contest',
    title: 'Spring Build',
    bannerText: 'Build for spring.',
    body: 'Entries close soon.',
    startsAt: new Date(Date.now() - 3600000).toISOString(),
    endsAt: new Date(Date.now() + endsIn).toISOString()
  });

  /** A contest the sweep has started and closed. */
  const closedContest = async () => {
    const { id } = contest({ endsIn: -1000 });
    await sweepEvents();
    return Event.findById(id);
  };

  it('renders one broadcast per reader', async () => {
    const byAccount = createUser({ username: name('account') });
    setAccountLanguage(byAccount, 'qaa');
    const byRequest = createUser({ username: name('request') });
    const english = createUser({ username: name('english') });
    await closedContest();

    const closing = (messages) => ({ subject: messages[0].subject, body: messages[0].body });
    const englishBody = 'Entries for Spring Build are closed and judging has begun. The results will be announced here.';

    expect(closing(await inbox(byAccount, 'qab'))).toEqual({ subject: 'QAA Spring Build closed', body: englishBody });
    expect(closing(await inbox(byRequest, 'qab'))).toEqual({ subject: 'QAB Spring Build closed', body: englishBody });
    expect(closing(await inbox(english))).toEqual({ subject: 'Spring Build has closed', body: englishBody });
  });

  it('writes the results in the reader language, place by place', async () => {
    const reader = createUser({ username: name('results') });
    setAccountLanguage(reader, 'qaa');
    const row = (place, worldName, authorName) => ({ place, world_name: worldName, author_name: authorName });
    // No tie here: qaa has no list rules of its own, so a joined place would read in the host's locale.
    announceResults(contest(), [row(1, 'Sedge Landing', 'ilse'), row(2, 'Fen Gate', 'oren'), row(3, 'Low Ford', 'ash')]);

    const [results] = await inbox(reader);
    expect(results.subject).toBe('QAA Spring Build results');
    expect(results.body).toBe([
      'QAA Spring Build judged.',
      [
        'QAA gold — Sedge Landing (QAA by ilse)',
        'QAA silver — Fen Gate (QAA by oren)',
        'Third place: Low Ford (QAA by ash)'
      ].join('\n'),
      'QAA congratulations.'
    ].join('\n\n'));
  });

  it('shows an edited notice as written to every reader', async () => {
    const admin = createUser({ username: name('admin'), accountType: 'admin' });
    const reader = createUser({ username: name('edited') });
    setAccountLanguage(reader, 'qaa');
    const event = await closedContest();

    await request(app).put(`/api/messages/sent/${event.end_message_id}`).set(authHeader(admin))
      .send({ subject: 'Spring Build is closed', body: 'Judging starts Monday.', severity: 'info', scope: 'new', senderAs: 'team' });

    const [closing] = await inbox(reader);
    expect({ subject: closing.subject, body: closing.body })
      .toEqual({ subject: 'Spring Build is closed', body: 'Judging starts Monday.' });
  });
});

describe('Russian notices from the shipped catalog', () => {
  const Message = require('../src/models/Message');

  beforeAll(() => setCatalogRoots(DEFAULT_ROOTS));
  afterAll(() => setCatalogRoots([TEST_ROOT, ...DEFAULT_ROOTS]));

  const russianReader = () => {
    const user = createUser({ username: name('ru') });
    setAccountLanguage(user, 'ru');
    return user;
  };

  /** A notice row as an earlier build stored it: its kind and its values, with English text beside them. */
  const storedNotice = (recipient, noticeKind, noticeParams) => Message.create({
    senderId: null, recipientId: recipient.id, subject: 'English subject', body: 'English body', noticeKind, noticeParams
  });

  const readOne = async (user) => {
    const [notice] = await inbox(user);
    return { subject: notice.subject, body: notice.body };
  };

  it('writes a report notice as one whole sentence per target kind', async () => {
    const reporter = russianReader();
    storedNotice(reporter, 'reportResolved', { outcome: 'actioned', targetKind: 'listing', targetName: 'Sedge Landing', note: 'Staff note.' });

    expect(await readOne(reporter)).toEqual({
      subject: 'Ваша жалоба: приняты меры',
      body: 'Спасибо за жалобу на публикацию «Sedge Landing». Мы её рассмотрели и приняли меры.\n\nStaff note.'
    });
  });

  it.each([
    ['comment', 'Buy boots', 'Спасибо за жалобу на комментарий «Buy boots». Мы её рассмотрели и не нашли нарушений правил.'],
    ['profile', null, 'Спасибо за жалобу на профиль. Мы её рассмотрели и не нашли нарушений правил.'],
    ['world', 'Odd', 'Спасибо за жалобу на материал «Odd». Мы её рассмотрели и не нашли нарушений правил.']
  ])('reads a stored dismissed %s notice', async (targetKind, targetName, body) => {
    const reporter = russianReader();
    storedNotice(reporter, 'reportResolved', { outcome: 'dismissed', targetKind, targetName, note: null });

    expect(await readOne(reporter)).toEqual({ subject: 'Ваша жалоба рассмотрена', body });
  });

  it('writes the podium a place per line, a tie joined by the Russian list rules', async () => {
    const reader = russianReader();
    const row = (place, worldName, authorName) => ({ place, world_name: worldName, author_name: authorName });
    storedNotice(reader, 'eventResults', {
      title: 'Spring Build',
      placements: [row(1, 'Sedge Landing', 'ilse'), row(2, 'Fen Gate', 'oren'), row(2, 'Reed Hall', 'mara'),
        row(2, 'Mire Steps', 'tove'), row(3, 'Low Ford', 'ash')]
    });

    expect(await readOne(reader)).toEqual({
      subject: 'Конкурс «Spring Build»: результаты',
      body: [
        'Судейство конкурса «Spring Build» завершено.',
        [
          'Первое место: Sedge Landing (автор — ilse)',
          'Второе место: Fen Gate (автор — oren), Reed Hall (автор — mara) и Mire Steps (автор — tove)',
          'Третье место: Low Ford (автор — ash)'
        ].join('\n'),
        'Поздравляем и благодарим всех, кто участвовал.'
      ].join('\n\n')
    });
  });

  it('reads a stored closing notice', async () => {
    const reader = russianReader();
    storedNotice(reader, 'eventClosed', { title: 'Spring Build' });

    expect(await readOne(reader)).toEqual({
      subject: 'Конкурс «Spring Build» закрыт',
      body: 'Приём работ на конкурс «Spring Build» закончился, началось судейство. Результаты объявят здесь.'
    });
  });

  it('reads a stored cancel notice', async () => {
    const reader = russianReader();
    storedNotice(reader, 'eventCanceled', { title: 'Spring Build' });

    expect(await readOne(reader)).toEqual({
      subject: 'Конкурс «Spring Build» отменён',
      body: 'Конкурс «Spring Build» отменён и больше не проводится.'
    });
  });
});

describe('catalog plurals', () => {
  it('picks the plural form by the language rules', () => {
    expect([1, 3, 5, 21].map((count) => text('ru', 'test.worlds', { count })))
      .toEqual(['1 мир', '3 мира', '5 миров', '21 мир']);
  });

  it('uses the English forms for a language that lacks the key', () => {
    expect([1, 5].map((count) => text('qaa', 'test.worlds', { count }))).toEqual(['1 world', '5 worlds']);
  });
});

describe('the messageNotices schema step', () => {
  it('adds the notice columns to a live table, leaves its rows literal, and runs once', () => {
    const Database = require('better-sqlite3');
    const live = new Database(':memory:');
    live.exec('CREATE TABLE messages (id TEXT PRIMARY KEY, subject TEXT NOT NULL, body TEXT NOT NULL)');
    live.prepare("INSERT INTO messages (id, subject, body) VALUES ('m1', 'Old', 'Text')").run();
    const step = require('../src/schema/steps/messageNotices');

    expect(step.apply(live)).toBe(true);
    expect(step.apply(live)).toBe(false);
    expect(live.prepare('SELECT subject, notice_kind, notice_params FROM messages').all())
      .toEqual([{ subject: 'Old', notice_kind: null, notice_params: null }]);
    live.close();
  });
});
