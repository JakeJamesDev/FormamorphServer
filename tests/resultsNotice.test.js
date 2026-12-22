import { describe, it, expect, afterEach, vi } from 'vitest';
import { createRequire } from 'module';
import { app, request, db, migrate, Event } from './context.js';
import { createUser, authHeader } from './helpers.js';
import {
  account, announce, editPodium, erase, inbox, lines, makeDue, rename, sendRename, warnings
} from './accountFlows.js';

const require = createRequire(import.meta.url);
const { mergeUsers } = require('../src/utils/mergeUsers');
const { sweepDeletions } = require('../src/utils/sweepDeletions');
const { PLACEHOLDER_ID, PLACEHOLDER_USERNAME } = require('../src/config/accountDeletion');

/**
 * The results Notice in every inbox after its winners are renamed, merged or erased. It shows the names that
 * the Podium shows, and nobody is told about the change.
 */

const admin = () => createUser({ accountType: 'admin' });

/** The results Notice's row. */
const noticeOf = (event) => db
  .prepare('SELECT * FROM messages WHERE id = ?').get(Event.findById(event.id).results_message_id);

const entriesOf = (event) => JSON.parse(noticeOf(event).notice_params).placements;

/** The results Notice as one reader gets it. */
const shown = async (event, user, language) => {
  const { id } = noticeOf(event);
  return (await inbox(user, language)).find((notice) => notice.id === id);
};

/** Save the results Notice as an admin does, which makes it plain text. */
const editNotice = async (event, body, subject = 'The results') => {
  const { status } = await request(app).put(`/api/messages/sent/${noticeOf(event).id}`).set(authHeader(admin()))
    .send({ subject, body, severity: 'info', scope: 'new', senderAs: 'team' });
  expect(status).toBe(200);
};

/** Each operation on `wren_hallow`, and the name that a Podium shows afterwards. */
const OPERATIONS = [
  ['a rename', 'wren_chosen', () => rename(account('wren_hallow'), 'wren_chosen')],
  ['a merge', 'kept_one', () => mergeUsers('wren_hallow', createUser({ username: 'kept_one' }).username, { dryRun: false })],
  ['an Erasure', PLACEHOLDER_USERNAME, () => erase(account('wren_hallow'))]
];

const leftover = (event) =>
  `Results Notice ${noticeOf(event).id} of Event ${event.id} can still hold an account's old name.`;

afterEach(() => vi.restoreAllMocks());

describe('a results Notice with stored values', () => {
  it('stores each author’s account ID with the other values', async () => {
    const event = await announce([1, 'Sedge Landing', 'wren_hallow'], [2, 'Marsh Light', 'marrowlark']);

    expect(entriesOf(event)).toEqual([
      { place: 1, world_name: 'Sedge Landing', author_id: account('wren_hallow').id, author_name: 'wren_hallow' },
      { place: 2, world_name: 'Marsh Light', author_id: account('marrowlark').id, author_name: 'marrowlark' }
    ]);
  });

  it.each(OPERATIONS)('shows the Podium’s name after %s, in each language and in the stored text', async (_label, name, operate) => {
    const reader = createUser();
    const event = await announce([1, 'Sedge Landing', 'wren_hallow'], [2, 'Marsh Light', 'marrowlark']);
    const winner = account('wren_hallow').id;

    await operate();

    const english = [
      'Autumn Ruins has been judged.',
      `First place: Sedge Landing by ${name}\nSecond place: Marsh Light by marrowlark`,
      'Congratulations, and thank you to everyone who entered.'
    ].join('\n\n');
    expect((await shown(event, reader)).body).toBe(english);
    expect(noticeOf(event).body).toBe(english);
    expect((await shown(event, reader, 'ru')).body)
      .toContain(`Первое место: Sedge Landing (автор — ${name})\nВторое место: Marsh Light (автор — marrowlark)`);
    const now = db.prepare('SELECT id FROM users WHERE username = ?').get(name).id;
    expect(entriesOf(event).map((entry) => entry.author_id)).toEqual([now, account('marrowlark').id]);
    expect(now === winner).toBe(name === 'wren_chosen');
  });

  it('stores the Placeholder’s ID after an Erasure', async () => {
    const event = await announce([1, 'Sedge Landing', 'wren_hallow']);

    await erase(account('wren_hallow'), true);

    expect(entriesOf(event)[0]).toMatchObject({ author_id: PLACEHOLDER_ID, author_name: PLACEHOLDER_USERNAME });
  });

  it.each([['kept', false], ['deleted', true]])('holds neither name of a renamed winner after an Erasure with content %s', async (_label, deleteContent) => {
    const reader = createUser();
    const event = await announce([1, 'Sedge Landing', 'wren_hallow']);
    const winner = account('wren_hallow');
    await rename(winner, 'wren_chosen');
    expect((await shown(event, reader)).body).toContain('Sedge Landing by wren_chosen');

    await erase(winner, deleteContent);

    expect((await shown(event, reader)).body).toContain(`Sedge Landing by ${PLACEHOLDER_USERNAME}`);
    expect((await shown(event, reader, 'ru')).body).toContain(`Sedge Landing (автор — ${PLACEHOLDER_USERNAME})`);
    expect(JSON.stringify(noticeOf(event))).not.toMatch(/wren_hallow|wren_chosen/);
  });

  it('is never logged, also when a Listing has exactly the account’s name', async () => {
    const warned = warnings();
    await announce([1, 'wren_hallow', 'wren_hallow']);

    await rename(account('wren_hallow'), 'wren_chosen');

    expect(lines(warned)).toEqual([]);
  });

  it('loses the name of an erased winner whose Place a Podium edit took away', async () => {
    const event = await announce([1, 'Sedge Landing', 'wren_hallow'], [2, 'Marsh Light', 'marrowlark']);
    const { world_id: worldId } = Event.placements(event.id)[1];
    expect((await editPodium(event, [{ place: 1, worldId }])).status).toBe(200);

    await erase(account('wren_hallow'));

    expect(JSON.stringify(noticeOf(event))).not.toContain('wren_hallow');
    expect(noticeOf(event).body).toContain(`Sedge Landing by ${PLACEHOLDER_USERNAME}`);
  });

  it('keeps the winner’s name when another account takes the old one and is erased', async () => {
    const event = await announce([1, 'Sedge Landing', 'wren_hallow']);
    await rename(account('wren_hallow'), 'wren_chosen');
    const before = noticeOf(event);

    await erase(createUser({ username: 'wren_hallow' }));

    expect(before.body).toContain('Sedge Landing by wren_chosen');
    expect(noticeOf(event)).toEqual(before);
  });
});

describe.each(OPERATIONS)('a Notice that %s changes stays quiet', (_operation, name, operate) => {
  it.each([
    ['with stored values', () => {}],
    ['in plain text', (event) => editNotice(event, 'Sedge Landing by wren_hallow won.')]
  ])('%s', async (_label, prepare) => {
    const [read, dismissed, unread] = [createUser(), createUser(), createUser()];
    const event = await announce([1, 'Sedge Landing', 'wren_hallow']);
    await prepare(event);
    const before = noticeOf(event);
    await request(app).post(`/api/messages/${before.id}/read`).set(authHeader(read));
    await request(app).delete(`/api/messages/${before.id}`).set(authHeader(dismissed));
    const seen = await shown(event, read);

    await operate();

    const after = await shown(event, read);
    expect(after.body).toContain(`Sedge Landing by ${name}`);
    expect(seen.readAt).toBeTruthy();
    expect(after).toEqual({ ...seen, body: after.body });
    expect(await shown(event, dismissed)).toBeUndefined();
    expect((await shown(event, unread)).readAt).toBeNull();
    expect(noticeOf(event).edited_at).toBe(before.edited_at);
  });

  it.each([
    ['with stored values', () => {}],
    ['in plain text', (event) => editNotice(event, 'Sedge Landing by wren_hallow won.')]
  ])('and a recalled one %s changes too', async (_label, prepare) => {
    const event = await announce([1, 'Sedge Landing', 'wren_hallow']);
    await prepare(event);
    await request(app).delete(`/api/messages/sent/${noticeOf(event).id}`).set(authHeader(admin()));
    const { recalled_at: recalledAt } = noticeOf(event);

    await operate();

    expect(recalledAt).toBeTruthy();
    expect(noticeOf(event).recalled_at).toBe(recalledAt);
    expect(noticeOf(event).body).toContain(`Sedge Landing by ${name}`);
  });
});

describe('a Notice that can’t be saved', () => {
  const state = (event) => JSON.stringify([
    db.prepare('SELECT * FROM users ORDER BY id').all(),
    db.prepare('SELECT id, author_id FROM worlds ORDER BY id').all(),
    Event.placements(event.id), noticeOf(event)
  ]);

  const whileNoticesFail = async (run) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    db.exec("CREATE TEMP TRIGGER fail_notice BEFORE UPDATE ON messages BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    try {
      return await run();
    } finally {
      db.exec('DROP TRIGGER fail_notice');
    }
  };

  it('stops a rename, and the account keeps its name and its flag', async () => {
    const event = await announce([1, 'Sedge Landing', 'wren_hallow']);
    const winner = account('wren_hallow');
    db.prepare('UPDATE users SET username_rename_required = 1 WHERE id = ?').run(winner.id);
    const before = state(event);

    const refused = await whileNoticesFail(() => sendRename(winner, 'wren_chosen'));

    expect(refused.status).toBe(500);
    expect(state(event)).toBe(before);
    await rename(winner, 'wren_chosen');
    expect(noticeOf(event).body).toContain('Sedge Landing by wren_chosen');
  });

  it('stops a merge', async () => {
    const event = await announce([1, 'Sedge Landing', 'wren_hallow']);
    createUser({ username: 'kept_one' });
    const before = state(event);

    await whileNoticesFail(() => expect(mergeUsers('wren_hallow', 'kept_one', { dryRun: false })).rejects.toThrow('disk full'));

    expect(state(event)).toBe(before);
  });

  it.each([['kept', false], ['deleted', true]])('stops an Erasure with content %s, and the next sweep does it', async (_label, deleteContent) => {
    const event = await announce([1, 'Sedge Landing', 'wren_hallow']);
    await makeDue(account('wren_hallow'), deleteContent);
    const before = state(event);

    expect(await whileNoticesFail(() => sweepDeletions())).toBe(0);

    expect(state(event)).toBe(before);
    expect(await sweepDeletions()).toBe(1);
    expect(JSON.stringify(noticeOf(event))).not.toContain('wren_hallow');
  });
});

describe('the merge report', () => {
  it('counts the changed Notices, and the dry run counts the same', async () => {
    const events = [
      await announce([1, 'Sedge Landing', 'wren_hallow'], [2, 'Marsh Light', 'marrowlark']),
      await announce([1, 'Frost Sedge', 'wren_second']),
      await announce([1, 'Low Ford', 'wren_third']),
      await announce([1, 'Fen Gate', 'someone_else'])
    ];
    await mergeUsers('wren_second', 'wren_hallow', { dryRun: false });
    await mergeUsers('wren_third', 'wren_hallow', { dryRun: false });
    await editNotice(events[1], 'Frost Sedge by wren_hallow won.');
    await editNotice(events[2], 'We have a winner.');
    createUser({ username: 'kept_one' });
    const before = events.map(noticeOf);

    const planned = await mergeUsers('wren_hallow', 'kept_one');
    expect(events.map(noticeOf)).toEqual(before);
    const done = await mergeUsers('wren_hallow', 'kept_one', { dryRun: false });

    expect([planned.notices, done.notices]).toEqual([2, 2]);
    expect(noticeOf(events[1]).body).toBe('Frost Sedge by kept_one won.');
    expect([events[2], events[3]].map(noticeOf)).toEqual(before.slice(2));
  });
});

describe('a plain-text results Notice', () => {
  it.each(OPERATIONS)('changes only the name in the phrase after %s', async (_label, name, operate) => {
    const warned = warnings();
    const event = await announce([1, 'Sedge Landing', 'wren_hallow'], [2, 'Marsh Light', 'marrowlark']);
    const body = (author) => `Hi all!\n\nGold: Sedge Landing by ${author}, and  silver: Marsh Light by marrowlark.\n— the team`;
    await editNotice(event, body('wren_hallow'), 'Sedge Landing by wren_hallow wins');

    await operate();

    expect(noticeOf(event)).toMatchObject({
      body: body(name), subject: `Sedge Landing by ${name} wins`, notice_kind: null, notice_params: null
    });
    expect(lines(warned)).toEqual([]);
  });

  it.each(OPERATIONS)('leaves longer names on the same Podium alone after %s, and logs nothing', async (_label, name, operate) => {
    const warned = warnings();
    const names = ['wren_hallow', 'wren_hallowed', 'wren_hallow moss', 'wren_hallow-reed'];
    const event = await announce(...names.map((author, index) => [Math.min(index + 1, 3), 'Marsh Light', author]));
    const body = (author) => [author, ...names.slice(1)].map((each) => `Marsh Light by ${each}`).join(' and ');
    await editNotice(event, body('wren_hallow'));

    await operate();

    expect(noticeOf(event).body).toBe(body(name));
    expect(lines(warned)).toEqual([]);
  });

  it('leaves a longer name alone that a Podium edit took away', async () => {
    const warned = warnings();
    const event = await announce([1, 'Marsh Light', 'Лад'], [2, 'Marsh Light', 'Лада'], [3, 'Marsh Light', 'Лад-я']);
    const body = (author) => `Marsh Light by Лада, Marsh Light by Лад-я, Marsh Light by ${author}`;
    await editNotice(event, body('Лад'));
    await editPodium(event, [{ place: 1, worldId: Event.placements(event.id)[0].world_id }]);

    await erase(account('Лад'));

    expect(noticeOf(event).body).toBe(body(PLACEHOLDER_USERNAME));
    expect(lines(warned)).toEqual([]);
  });

  it.each([
    ['another alphabet', 'Лада'],
    ['punctuation at the end', 'wren (hal.)'],
    ['a combining mark at the end', 'wre\u0301n\u0301'],
    ['a dollar pattern', "wren$&$'"]
  ])('changes a name with %s', async (_label, username) => {
    const warned = warnings();
    const event = await announce([1, 'Marsh Light', username]);
    const body = (author) => `Marsh Light by ${author}--what a world! Marsh Light by ${author}, again. Marsh Light by ${author}`;
    await editNotice(event, body(username));

    await rename(account(username), 'wren_chosen');

    expect(noticeOf(event).body).toBe(body('wren_chosen'));
    expect(lines(warned)).toEqual([]);
  });

  it('leaves the Place of another winner alone whose Listing name ends the same', async () => {
    const event = await announce([1, 'Marsh Light', 'wren_hallow'], [2, 'Old Marsh Light', 'marrowlark']);
    // An older release renames without the Podium. The second winner then took the first one's free name.
    db.prepare("UPDATE users SET username = 'wren_chosen' WHERE username = 'wren_hallow'").run();
    db.prepare("UPDATE event_placements SET author_name = 'wren_hallow' WHERE place = 2").run();
    warnings();
    await editNotice(event, 'Marsh Light by wren_hallow, Old Marsh Light by wren_hallow');

    await erase(account('wren_chosen'));

    expect(noticeOf(event).body).toBe(`Marsh Light by ${PLACEHOLDER_USERNAME}, Old Marsh Light by wren_hallow`);
  });

  it('uses the name on the Place when that is from before a rename, and logs either name that is left', async () => {
    const warned = warnings();
    const first = await announce([1, 'Sedge Landing', 'wren_hallow']);
    const second = await announce([1, 'Sedge Landing', 'other_one']);
    const third = await announce([1, 'Sedge Landing', 'third_one']);
    for (const from of ['other_one', 'third_one']) await mergeUsers(from, 'wren_hallow', { dryRun: false });
    await editNotice(first, 'Sedge Landing by wren_hallow won.');
    await editNotice(second, 'Sedge Landing by wren_hallow won. Well done, wren_hallow!');
    await editNotice(third, 'Sedge Landing by wren_hallow won. Well done, wren_chosen!');
    // An older release renames without the Podium.
    db.prepare("UPDATE users SET username = 'wren_chosen' WHERE username = 'wren_hallow'").run();

    await erase(account('wren_chosen'));

    const won = `Sedge Landing by ${PLACEHOLDER_USERNAME} won.`;
    expect([first, second, third].map((event) => noticeOf(event).body))
      .toEqual([won, `${won} Well done, wren_hallow!`, `${won} Well done, wren_chosen!`]);
    expect(lines(warned).sort()).toEqual([leftover(second), leftover(third)].sort());
  });
});

describe('a rename back to the name that the Place still holds', () => {
  it('changes and logs nothing', async () => {
    const event = await announce([1, 'Sedge Landing', 'wren_hallow']);
    await editNotice(event, 'Sedge Landing by wren_hallow won.');
    const before = noticeOf(event);
    // An older release renames without the Podium.
    db.prepare("UPDATE users SET username = 'wren_chosen' WHERE username = 'wren_hallow'").run();
    const warned = warnings();

    await rename(account('wren_chosen'), 'wren_hallow');

    expect(noticeOf(event)).toEqual(before);
    expect(lines(warned)).toEqual([]);
  });
});

describe('a reworded phrase in a plain-text Notice', () => {
  const reworded = async (body = 'Gold goes to wren_hallow for Sedge Landing.', subject = undefined) => {
    const event = await announce([1, 'Sedge Landing', 'wren_hallow'], [2, 'wren_hallow’s Fen', 'marrowlark']);
    await editNotice(event, body, subject);
    return event;
  };

  it.each(OPERATIONS)('stays after %s, and one line names the Notice and the Event', async (_label, _name, operate) => {
    const event = await reworded();
    const before = noticeOf(event);
    const warned = warnings();

    await operate();

    expect(noticeOf(event)).toEqual(before);
    expect(lines(warned)).toEqual([leftover(event)]);
    expect(leftover(event)).not.toContain('wren');
  });

  it('is logged by a dry run of a merge too', async () => {
    const event = await reworded();
    createUser({ username: 'kept_one' });
    const warned = warnings();

    expect((await mergeUsers('wren_hallow', 'kept_one')).notices).toBe(0);

    expect(lines(warned)).toEqual([leftover(event)]);
  });

  it('is logged when only the subject holds the name', async () => {
    const event = await reworded('We have a winner.', 'Well done, wren_hallow');
    const warned = warnings();

    await erase(account('wren_hallow'));

    expect(lines(warned)).toEqual([leftover(event)]);
  });

  it.each([
    ['nothing for a longer Listing name that holds it', 'Sedge Landing by wren_hallow, wren_hallow’s Fen by marrowlark', 0],
    ['a line for a name between typed dashes', 'Well done--wren_hallow--again!', 1],
    ['a line when the name also stands elsewhere', 'wren_hallow’s Fen by marrowlark. Thank you, wren_hallow!', 1],
    ['nothing for the new name that holds it', 'Sedge Landing by wren_hallow', 0],
    ['nothing for another word that ends with it', 'Thank you, little-wren_hallow and Ёwren_hallow!', 0]
  ])('logs %s', async (_label, body, count) => {
    const event = await reworded(body);
    const warned = warnings();

    await rename(account('wren_hallow'), 'wren_hallow too');

    expect(lines(warned)).toEqual(Array(count).fill(leftover(event)));
  });

  it('logs a line for a Listing with exactly the account’s name', async () => {
    const event = await announce([1, 'wren_hallow', 'wren_hallow']);
    await editNotice(event, 'wren_hallow by wren_hallow won.');
    const warned = warnings();

    await erase(account('wren_hallow'));

    expect(noticeOf(event).body).toBe(`wren_hallow by ${PLACEHOLDER_USERNAME} won.`);
    expect(lines(warned)).toEqual([leftover(event)]);
  });
});

describe('a boot after the results Notice was sent', () => {
  /** Boot again. Says whether the step changed something. */
  const boot = () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    return migrate(db).includes('placementAuthors');
  };

  /** The Notice and the Podium as an older release writes them: with names and no account. */
  const withoutIds = (event) => {
    const params = JSON.parse(noticeOf(event).notice_params);
    for (const entry of params.placements) delete entry.author_id;
    db.prepare('UPDATE messages SET notice_params = ? WHERE id = ?').run(JSON.stringify(params), noticeOf(event).id);
    db.prepare('UPDATE event_placements SET author_id = NULL WHERE event_id = ?').run(event.id);
  };

  it('links it, an Erasure then finds it, and the next boot changes nothing', async () => {
    const event = await announce([1, 'Sedge Landing', 'wren_hallow'], [2, 'Marsh Light', 'marrowlark']);
    const written = noticeOf(event);
    withoutIds(event);

    expect(boot()).toBe(true);
    expect(entriesOf(event)).toEqual(JSON.parse(written.notice_params).placements);
    expect(noticeOf(event).body).toBe(written.body);
    expect(boot()).toBe(false);

    await erase(account('wren_hallow'), true);
    const erased = noticeOf(event);
    expect(erased.body).toContain(`Sedge Landing by ${PLACEHOLDER_USERNAME}`);
    expect(boot()).toBe(false);
    expect(noticeOf(event)).toEqual(erased);
  });
});
