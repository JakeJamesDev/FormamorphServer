import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'module';
import { app, request, db, Event, sweepEvents } from './context.js';
import { createUser, authHeader, worldPayload, fromItsOwnAddress } from './helpers.js';

/** English mail and notice text, pinned byte for byte. */

const require = createRequire(import.meta.url);
const { setMailTransport, resetMailTransport, captureTransport } = require('../src/utils/mail');
const { announceResults } = require('../src/utils/sweepEvents');
const { SITE_URL } = require('../src/config/mail');

let mail;

beforeEach(() => {
  mail = captureTransport();
  setMailTransport(mail);
});

afterEach(() => {
  resetMailTransport();
  db.exec('DELETE FROM account_tokens');
});

const withoutToken = (text) => text.replace(/token=[A-Za-z0-9_%-]+/g, 'token=TOKEN');

const accountHtml = (lead, label, path, note) => {
  const href = `${SITE_URL}/${path}?token=TOKEN`;
  return [
    '<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#1f2937;max-width:520px;">',
    `<p style="margin:0 0 20px;">${lead}</p>`,
    '<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 20px;"><tr>',
    '<td style="border-radius:6px;background:#3a7e41;">',
    `<a href="${href}" style="display:inline-block;padding:12px 22px;font-weight:bold;color:#ffffff;text-decoration:none;border-radius:6px;">${label}</a>`,
    '</td></tr></table>',
    `<p style="margin:0 0 24px;">${note}</p>`,
    '<hr style="border:none;border-top:1px solid #e5e7eb;margin:0 0 16px;">',
    '<p style="margin:0 0 4px;font-size:13px;color:#6b7280;">Button not working? Paste this link into your browser:</p>',
    `<p style="margin:0;font-size:13px;color:#6b7280;word-break:break-all;"><a href="${href}" style="color:#6b7280;">${href}</a></p>`,
    '</div>'
  ].join('\n');
};

describe('English account mail', () => {
  it('writes the verification mail', async () => {
    await fromItsOwnAddress(request(app).post('/api/auth/register')
      .send({ username: 'pinned-verify', password: 'password123', email: 'pinned-verify@example.test' }));

    const [sent] = mail.messages;
    expect(sent.subject).toBe('Verify your Formamorph email address');
    expect(withoutToken(sent.text)).toBe([
      'Confirm this address so it can recover your account.',
      '',
      `${SITE_URL}/verify-email?token=TOKEN`,
      '',
      "The link works once. If you didn't ask for it, ignore this mail."
    ].join('\n'));
    expect(withoutToken(sent.html)).toBe(accountHtml(
      'Confirm this address so it can recover your account.',
      'Verify My Email Address',
      'verify-email',
      "The link works once. If you didn't ask for it, ignore this mail."
    ));
  });

  it('writes the reset mail', async () => {
    const user = createUser({ username: 'pinned-reset' });
    db.prepare('UPDATE users SET email = ?, email_verified_at = ? WHERE id = ?')
      .run('pinned-reset@example.test', new Date().toISOString(), user.id);

    await fromItsOwnAddress(request(app).post('/api/auth/request-password-reset').send({ account: 'pinned-reset' }));

    const [sent] = mail.messages;
    const note = "The link works once and expires in an hour. If you didn't ask for it, ignore this mail. Your password stays as it is.";
    expect(sent.subject).toBe('Reset your Formamorph password');
    expect(withoutToken(sent.text)).toBe([
      'Set a new password for your account.', '', `${SITE_URL}/reset-password?token=TOKEN`, '', note
    ].join('\n'));
    expect(withoutToken(sent.html)).toBe(accountHtml('Set a new password for your account.', 'Set a New Password', 'reset-password', note));
  });
});

const inbox = async (user) => (await request(app).get('/api/messages').set(authHeader(user))).body.data;

const textOf = (message) => ({ subject: message.subject, body: message.body });

describe('English report notices', () => {
  const resolveOn = async (outcome, note, over = {}) => {
    const author = createUser({ username: `author-${outcome}-${Boolean(note)}` });
    const reporter = createUser({ username: `reporter-${outcome}-${Boolean(note)}` });
    const mod = createUser({ username: `mod-${outcome}-${Boolean(note)}`, accountType: 'mod' });
    const id = (await request(app).post('/api/worlds').set(authHeader(author))
      .send(worldPayload({ name: 'Sedge Landing', ...over }))).body.data.id;
    await request(app).post('/api/reports').set(authHeader(reporter))
      .send({ targetKind: 'listing', targetId: id, category: 'stolen' });
    await request(app).post('/api/reports/resolve').set(authHeader(mod))
      .send({ targetKind: 'listing', targetId: id, outcome, ...(note ? { note } : {}) });
    return inbox(reporter);
  };

  it('writes the actioned notice', async () => {
    const [notice] = await resolveOn('actioned');
    expect(textOf(notice)).toEqual({
      subject: 'Your report — action taken',
      body: 'Thank you for reporting the listing "Sedge Landing". We reviewed it and took action.'
    });
  });

  it('writes the dismissed notice with a staff note', async () => {
    const [notice] = await resolveOn('dismissed', '  Thanks for the care.  ');
    expect(textOf(notice)).toEqual({
      subject: 'Your report — reviewed',
      body: 'Thank you for reporting the listing "Sedge Landing". We reviewed it and found nothing that breaks the rules.\n\nThanks for the care.'
    });
  });
});

describe('English event notices', () => {
  const reader = () => createUser({ username: `reader-${Math.random().toString(16).slice(2, 8)}` });

  const contest = ({ endsIn = 3600000 } = {}) => Event.create({
    type: 'contest',
    title: 'Spring Build',
    bannerText: 'Build for spring.',
    body: 'Entries close soon.',
    startsAt: new Date(Date.now() - 3600000).toISOString(),
    endsAt: new Date(Date.now() + endsIn).toISOString()
  });

  it('writes the closing notice', async () => {
    const user = reader();
    contest({ endsIn: -1000 });
    await sweepEvents();

    const [closing] = await inbox(user);
    expect(textOf(closing)).toEqual({
      subject: 'Spring Build has closed',
      body: 'Entries for Spring Build are closed and judging has begun. The results will be announced here.'
    });
  });

  it('writes the cancel notice', async () => {
    const user = reader();
    const event = contest();
    await sweepEvents();
    const staff = createUser({ username: 'canceler', accountType: 'admin' });
    await request(app).post(`/api/events/${event.id}/cancel`).set(authHeader(staff)).send({});

    const [cancelled] = await inbox(user);
    expect(textOf(cancelled)).toEqual({
      subject: 'Spring Build has been cancelled',
      body: 'Spring Build has been cancelled and is no longer running.'
    });
  });

  it('writes the results notice', async () => {
    const user = reader();
    const event = contest();
    const row = (place, worldName, authorName) => ({ place, world_name: worldName, author_name: authorName });

    announceResults(event, [
      row(1, 'Sedge Landing', 'ilse'),
      row(2, 'Fen Gate', 'oren'),
      row(2, 'Reed Hall', 'mara'),
      row(2, 'Mire Steps', 'tove'),
      row(3, 'Low Ford', 'ash')
    ]);

    const [results] = await inbox(user);
    expect(textOf(results)).toEqual({
      subject: 'Spring Build — the results',
      body: [
        'Spring Build has been judged.',
        'First place: Sedge Landing by ilse\nSecond place: Fen Gate by oren, Reed Hall by mara, and Mire Steps by tove\nThird place: Low Ford by ash',
        'Congratulations, and thank you to everyone who entered.'
      ].join('\n\n')
    });
  });
});

describe('English notice wording for every target and length', () => {
  const { resolutionNotice } = require('../src/utils/reportNotices');
  const { endBroadcast } = require('../src/utils/eventBroadcasts');

  it.each([
    ['listing', 'Sedge Landing', 'the listing "Sedge Landing"'],
    ['comment', 'Buy boots', 'the comment "Buy boots"'],
    ['profile', 'ilse', 'the profile "ilse"'],
    ['world', 'Odd', 'the content "Odd"'],
    ['listing', null, 'a listing'],
    ['comment', null, 'a comment'],
    ['profile', null, 'a profile'],
    ['world', null, 'content']
  ])('names a %s target %s', (targetKind, targetName, phrase) => {
    const notice = resolutionNotice({ target_kind: targetKind, target_name: targetName }, 'actioned');

    expect(notice.body).toBe(`Thank you for reporting ${phrase}. We reviewed it and took action.`);
  });

  it('names an unnamed world target in a dismissed notice', () => {
    const notice = resolutionNotice({ target_kind: 'world', target_name: null }, 'dismissed');

    expect(notice.body).toBe('Thank you for reporting content. We reviewed it and found nothing that breaks the rules.');
  });

  it('clamps a long staff note to the body cap', () => {
    const notice = resolutionNotice({ target_kind: 'listing', target_name: 'Sedge Landing' }, 'dismissed', 'n'.repeat(5000));

    expect(notice.body).toHaveLength(4000);
    expect(notice.body.endsWith('n…')).toBe(true);
  });

  it('clamps a long event title in the subject', () => {
    const notice = endBroadcast({ title: 't'.repeat(200) });

    expect(notice.subject).toBe(`${'t'.repeat(119)}…`);
  });
});
