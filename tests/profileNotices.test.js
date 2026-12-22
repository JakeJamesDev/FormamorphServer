import { describe, it, expect, afterEach, vi } from 'vitest';
import { createRequire } from 'module';
import { app, request, db } from './context.js';
import { createUser, authHeader, fromItsOwnAddress } from './helpers.js';
import { account, erase, makeDue, rename } from './accountFlows.js';

const require = createRequire(import.meta.url);
const { mergeUsers } = require('../src/utils/mergeUsers');
const { sweepDeletions } = require('../src/utils/sweepDeletions');

/**
 * The Notice that a reporter of a profile gets, when the reported account is gone. An Erasure takes the name
 * out of the sent ones, and a later one has none.
 */

const NOTE = 'We wrote to them.';
const UNNAMED = 'Thank you for reporting a profile. We reviewed it and took action.';
const named = (name) => `Thank you for reporting the profile "${name}". We reviewed it and took action.`;

const admin = () => createUser({ accountType: 'admin' });

const report = async (reporter, username) => {
  const res = await fromItsOwnAddress(request(app).post('/api/reports').set(authHeader(reporter))
    .send({ targetKind: 'profile', targetId: account(username).id, category: 'spam' }));
  expect(res.status).toBe(201);
  return account(username).id;
};

const resolve = async (targetId) => {
  const res = await request(app).post('/api/reports/resolve').set(authHeader(admin()))
    .send({ targetKind: 'profile', targetId, outcome: 'actioned', note: NOTE });
  expect(res.status).toBe(200);
};

/** A new account, reported by `reporter` and resolved. */
const reportedAndResolved = async (reporter, username) => {
  createUser({ username });
  await resolve(await report(reporter, username));
};

const inbox = async (user, language) => {
  const read = request(app).get('/api/messages').set(authHeader(user));
  return (await (language ? read.set('Accept-Language', language) : read)).body.data;
};

const rows = (user) => db.prepare('SELECT * FROM messages WHERE recipient_id = ? ORDER BY rowid').all(user.id);

const editNotice = async (row, subject, body) => {
  const res = await request(app).put(`/api/messages/sent/${row.id}`).set(authHeader(admin()))
    .send({ subject, body, severity: 'info', scope: 'existing', senderAs: 'team' });
  expect(res.status).toBe(200);
};

const merge = (from, into) => mergeUsers(from, createUser({ username: into }).username, { dryRun: false });

const warnings = () => vi.spyOn(console, 'warn').mockImplementation(() => {});
const lines = (spy) => spy.mock.calls.map((call) => call.join(' '));

afterEach(() => vi.restoreAllMocks());

describe('a Report on a profile that is resolved after the account is gone', () => {
  it.each([
    ['an Erasure', 'gone_erased', () => erase(account('gone_erased'))],
    ['a merge', 'gone_merged', () => merge('gone_merged', 'gone_kept')]
  ])('gives the text without a name after %s', async (_label, username, operate) => {
    const reporter = createUser();
    createUser({ username });
    const targetId = await report(reporter, username);

    await operate();
    await resolve(targetId);

    const [notice] = rows(reporter);
    expect(notice.body).toBe(`${UNNAMED}\n\n${NOTE}`);
    expect((await inbox(reporter))[0].body).toBe(`${UNNAMED}\n\n${NOTE}`);
    const german = (await inbox(reporter, 'de'))[0].body;
    expect(german).not.toContain(username);
    expect(german).not.toBe(notice.body);
  });
});

describe('a sent Notice about a profile Report', () => {
  it('loses the name of an erased account, quietly, and no other name', async () => {
    const [reader, dismisser] = [createUser(), createUser()];
    createUser({ username: 'sent_erased' });
    const targetId = await report(reader, 'sent_erased');
    await report(dismisser, 'sent_erased');
    await resolve(targetId);
    await reportedAndResolved(reader, 'sent_other');
    const [mine] = rows(reader);
    await request(app).post(`/api/messages/${mine.id}/read`).set(authHeader(reader));
    await request(app).delete(`/api/messages/${rows(dismisser)[0].id}`).set(authHeader(dismisser));
    const before = (await inbox(reader)).find((notice) => notice.id === mine.id);
    expect(before.body).toBe(`${named('sent_erased')}\n\n${NOTE}`);

    await erase(account('sent_erased'));

    const after = (await inbox(reader)).find((notice) => notice.id === mine.id);
    expect(before.readAt).toBeTruthy();
    expect(after).toEqual({ ...before, body: `${UNNAMED}\n\n${NOTE}` });
    expect(await inbox(dismisser)).toEqual([]);
    const german = (await inbox(reader, 'de')).find((notice) => notice.id === mine.id).body;
    expect(german).not.toContain('sent_erased');
    expect(german).toContain(NOTE);
    expect(rows(reader)[0]).toMatchObject({ body: `${UNNAMED}\n\n${NOTE}`, edited_at: null });
    expect(rows(dismisser)[0].body).not.toContain('sent_erased');
    expect(rows(reader)[1].body).toBe(`${named('sent_other')}\n\n${NOTE}`);
    expect(db.prepare('SELECT target_name, target_author_username FROM reports WHERE target_id = ?').get(targetId))
      .toEqual({ target_name: 'sent_erased', target_author_username: 'sent_erased' });
  });

  it('loses only the exact phrase in plain text', async () => {
    const warned = warnings();
    const reporter = createUser();
    await reportedAndResolved(reporter, 'plain_erased');
    await editNotice(rows(reporter)[0], 'About the profile "plain_erased"', `You reported the profile "plain_erased".\n\n${NOTE}`);

    await erase(account('plain_erased'));

    expect(rows(reporter)[0]).toMatchObject({ subject: 'About a profile', body: `You reported a profile.\n\n${NOTE}` });
    expect(lines(warned)).toEqual([]);
  });

  it('is logged without the name when staff reworded it, and an unedited staff message is not', async () => {
    const warned = warnings();
    const reporter = createUser();
    await reportedAndResolved(reporter, 'worded_erased');
    await editNotice(rows(reporter)[0], 'Your report', 'We acted on worded_erased.');
    const sent = await request(app).post('/api/messages').set(authHeader(admin()))
      .send({ recipientIds: [reporter.id], subject: 'Hello', body: 'worded_erased asked about you.', severity: 'info', senderAs: 'team' });
    expect(sent.status).toBe(201);
    const [reworded] = rows(reporter);

    await erase(account('worded_erased'));

    expect(rows(reporter).map((row) => row.body)).toEqual(['We acted on worded_erased.', 'worded_erased asked about you.']);
    expect(lines(warned)).toEqual([`Notice ${reworded.id} can still hold an erased account's name.`]);
  });

  it('changes a staff message with the phrase, and logs it when the name stands elsewhere too', async () => {
    const warned = warnings();
    const reporter = createUser();
    createUser({ username: 'open_erased' });
    await report(reporter, 'open_erased');
    const sent = await request(app).post('/api/messages').set(authHeader(admin())).send({
      recipientIds: [reporter.id], subject: 'Hello', body: 'On the profile "open_erased": open_erased wrote to us.',
      severity: 'info', senderAs: 'team'
    });
    expect(sent.status).toBe(201);
    const [message] = rows(reporter);

    await erase(account('open_erased'));

    expect(rows(reporter)[0].body).toBe('On a profile: open_erased wrote to us.');
    expect(lines(warned)).toEqual([`Notice ${message.id} can still hold an erased account's name.`]);
  });

  it('loses the name in both Notices when two reported accounts held it', async () => {
    const reporter = createUser();
    await reportedAndResolved(reporter, 'shared_name');
    await rename(account('shared_name'), 'first_holder');
    await reportedAndResolved(reporter, 'shared_name');

    await erase(account('shared_name'));

    expect(rows(reporter).map((row) => row.body)).toEqual([`${UNNAMED}\n\n${NOTE}`, `${UNNAMED}\n\n${NOTE}`]);
  });

  it('loses the name of a profile that was merged into the erased account', async () => {
    const reporter = createUser();
    await reportedAndResolved(reporter, 'old_profile');
    merge('old_profile', 'new_profile');

    await erase(account('new_profile'));

    expect(rows(reporter)[0].body).toBe(`${UNNAMED}\n\n${NOTE}`);
  });

  it.each([
    ['a rename', 'still_renamed', () => rename(account('still_renamed'), 'still_chosen')],
    ['a merge', 'still_merged', () => merge('still_merged', 'still_kept')]
  ])('stays as sent after %s', async (_label, username, operate) => {
    const reporter = createUser();
    await reportedAndResolved(reporter, username);
    const before = rows(reporter);

    await operate();

    expect(rows(reporter)).toEqual(before);
    expect(before[0].body).toContain(username);
  });

  it('keeps the whole account when it cannot be saved, and the next sweep erases it', async () => {
    const reporter = createUser();
    await reportedAndResolved(reporter, 'stuck_erased');
    const before = rows(reporter);
    db.exec("CREATE TEMP TRIGGER stuck BEFORE UPDATE ON messages BEGIN SELECT RAISE(ABORT, 'stuck'); END");
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await makeDue(account('stuck_erased'));

    try {
      expect(await sweepDeletions()).toBe(0);
      expect(account('stuck_erased').id).toBeTruthy();
      expect(rows(reporter)).toEqual(before);
    } finally {
      db.exec('DROP TRIGGER stuck');
    }
    expect(await sweepDeletions()).toBe(1);
    expect(rows(reporter)[0].body).not.toContain('stuck_erased');
  });
});
