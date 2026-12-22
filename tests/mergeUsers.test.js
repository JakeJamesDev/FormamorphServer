import { describe, it, expect, vi, afterEach } from 'vitest';
import { createRequire } from 'module';
import { app, request, db, Event } from './context.js';
import { createUser, authHeader, worldPayload, seedHostedCalls } from './helpers.js';
import { announce } from './accountFlows.js';

const require = createRequire(import.meta.url);
const { mergeUsers } = require('../src/utils/mergeUsers');
const { PLACEHOLDER_USERNAME } = require('../src/config/accountDeletion');
const User = require('../src/models/User');

/**
 * Folding a second account into the first. The work moves, the duplicates go, the old name is gone, and a
 * dry run reports all of it while changing nothing.
 */

const publish = async (user, name) =>
  (await request(app).post('/api/worlds').set(authHeader(user)).send(worldPayload({ name }))).body.data;

const comment = (user, worldId) =>
  request(app).post(`/api/worlds/${worldId}/comments`).set(authHeader(user)).send({ content: 'A remark' });

const like = (user, worldId) =>
  request(app).put(`/api/worlds/${worldId}/like`).set(authHeader(user)).send({ liked: true });

const follow = (user, id) => request(app).put(`/api/users/${id}/follow`).set(authHeader(user));

const readListing = (id) => request(app).get(`/api/worlds/${id}`);

const rows = (sql, ...args) => db.prepare(sql).all(...args);

/** Everything a merge could touch, for comparing before and after. */
const snapshot = () => JSON.stringify({
  users: rows('SELECT id, username FROM users ORDER BY id'),
  worlds: rows('SELECT id, author_id, contest_event_id FROM worlds ORDER BY id'),
  comments: rows('SELECT id, author_id FROM comments ORDER BY id'),
  likes: rows('SELECT world_id, user_id FROM world_likes ORDER BY 1, 2'),
  follows: rows('SELECT follower_id, followed_id FROM follows ORDER BY 1, 2'),
  placements: rows('SELECT event_id, author_name FROM event_placements ORDER BY 1'),
  reports: rows('SELECT id, reporter_id, target_author_id, target_gone_at FROM reports ORDER BY id'),
  audit: rows('SELECT id FROM audit_log ORDER BY id')
});

const addPlacement = (worldId, author) => {
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO events (id, type, title, banner_text, body, starts_at, ends_at, created_at, updated_at)
    VALUES ('e-1', 'contest', 'Autumn Ruins', 'Banner', 'Body', ?, ?, ?, ?)
  `).run(now, now, now, now);
  db.prepare(`
    INSERT INTO event_placements (event_id, place, world_id, world_name, author_id, author_name, created_at)
    VALUES ('e-1', 1, ?, 'Sedge Landing', ?, ?, ?)
  `).run(worldId, author.id, author.username, now);
};

/** File one report on a profile through the route. */
const reportProfile = async (reporter, id) => {
  const res = await request(app).post('/api/reports').set(authHeader(reporter))
    .send({ targetKind: 'profile', targetId: id, category: 'spam' });
  expect(res.status).toBe(201);
};

const reportOn = (id) => db.prepare('SELECT status, target_gone_at FROM reports WHERE target_id = ?').get(id);

/** Two accounts of one author, with a reader who follows both, and each account having liked the other. */
const seedPair = async () => {
  const main = createUser({ username: 'wren_hallow' });
  const spare = createUser({ username: 'wren_spare' });
  const reader = createUser({ username: 'reader' });
  const mainWorld = await publish(main, 'Sedge Landing');
  const spareWorld = await publish(spare, 'Marsh Light');
  await comment(spare, spareWorld.id);
  await comment(reader, spareWorld.id);
  expect((await follow(reader, main.id)).status).toBeLessThan(300);
  expect((await follow(reader, spare.id)).status).toBeLessThan(300);
  expect((await follow(main, spare.id)).status).toBeLessThan(300);
  expect((await like(main, spareWorld.id)).status).toBeLessThan(300);
  expect((await like(reader, spareWorld.id)).status).toBeLessThan(300);
  addPlacement(spareWorld.id, spare);
  return { main, spare, reader, mainWorld, spareWorld };
};

describe('a dry run', () => {
  it('reports the merge and changes nothing', async () => {
    const { main, spare } = await seedPair();
    const before = snapshot();

    const summary = await mergeUsers(spare.username, main.username);

    expect(summary.dryRun).toBe(true);
    expect(summary.moved['worlds.author_id']).toBe(1);
    expect(summary.moved['comments.author_id']).toBe(1);
    expect(summary.dropped['follows.followed_id']).toBe(1);
    expect(summary.selfFollows).toBe(1);
    expect(summary.selfLikes).toBe(1);
    expect(summary.placements).toBe(1);
    expect(snapshot()).toBe(before);
  });

  it('flags no report', async () => {
    const { main, spare, reader } = await seedPair();
    await reportProfile(reader, spare.id);

    await mergeUsers(spare.username, main.username);

    expect(reportOn(spare.id).target_gone_at).toBeNull();
  });
});

describe('a merge', () => {
  it('flags the open report on the profile that went away, and not the one on the kept profile', async () => {
    const { main, spare, reader } = await seedPair();
    await reportProfile(reader, spare.id);
    await reportProfile(reader, main.id);

    await mergeUsers(spare.username, main.username, { dryRun: false });

    expect(reportOn(spare.id).status).toBe('open');
    expect(reportOn(spare.id).target_gone_at).toBeTruthy();
    expect(reportOn(main.id).target_gone_at).toBeNull();
  });

  it('moves the listings and comments to the kept account', async () => {
    const { main, spare, spareWorld } = await seedPair();

    await mergeUsers(spare.username, main.username, { dryRun: false });

    expect(rows('SELECT author_id FROM worlds').map((w) => w.author_id)).toEqual([main.id, main.id]);
    const shown = await readListing(spareWorld.id);
    expect(shown.body.data.author.username).toBe(main.username);
    expect(rows('SELECT COUNT(*) AS n FROM comments WHERE author_id = ?', main.id)[0].n).toBe(1);
  });

  it('keeps one follow from a reader who followed both, and drops following yourself', async () => {
    const { main, spare, reader } = await seedPair();

    await mergeUsers(spare.username, main.username, { dryRun: false });

    expect(rows('SELECT follower_id, followed_id FROM follows ORDER BY 1')).toEqual([
      { follower_id: reader.id, followed_id: main.id }
    ]);
  });

  it('drops a like on what is now your own listing and keeps everyone else’s', async () => {
    const { main, spare, reader, spareWorld } = await seedPair();

    await mergeUsers(spare.username, main.username, { dryRun: false });

    expect(rows('SELECT user_id FROM world_likes WHERE world_id = ?', spareWorld.id)).toEqual([
      { user_id: reader.id }
    ]);
  });

  it('erases the old account and puts the kept name on its podium', async () => {
    const { main, spare } = await seedPair();

    await mergeUsers(spare.username, main.username, { dryRun: false });

    expect(rows('SELECT id FROM users WHERE id = ?', spare.id)).toEqual([]);
    expect(rows('SELECT author_name FROM event_placements')).toEqual([{ author_name: main.username }]);
  });

  it('moves the Formamorph AI usage and refusals, which have no foreign key', async () => {
    const { main, spare } = await seedPair();
    const now = new Date().toISOString();
    seedHostedCalls({ user_id: spare.id }, 2);
    db.prepare(`
      INSERT INTO hosted_refusals (day, user_id, tier, code, count, first_at, last_at, prompt_type)
      VALUES (?, ?, '', 'TURN_CAP', 1, ?, ?, '')
    `).run(now.slice(0, 10), spare.id, now, now);
    try {
      const summary = await mergeUsers(spare.username, main.username, { dryRun: false });

      expect(summary.moved).toMatchObject({ 'hosted_usage.user_id': 2, 'hosted_refusals.user_id': 1 });
      expect(rows('SELECT DISTINCT user_id FROM hosted_usage')).toEqual([{ user_id: main.id }]);
      expect(rows('SELECT user_id FROM hosted_refusals')).toEqual([{ user_id: main.id }]);
    } finally {
      db.exec('DELETE FROM hosted_usage; DELETE FROM hosted_refusals');
    }
  });

  it('writes the merge to the audit log under the kept account', async () => {
    const { main, spare } = await seedPair();

    await mergeUsers(spare.username, main.username, { dryRun: false });

    expect(rows("SELECT target_user_id, snippet FROM audit_log WHERE action = 'account_merged'")).toEqual([
      { target_user_id: main.id, snippet: spare.username }
    ]);
  });
});

describe('a refused merge', () => {
  it('changes nothing when the report flag cannot be written', async () => {
    const { main, spare, reader } = await seedPair();
    await reportProfile(reader, spare.id);
    const before = snapshot();
    db.exec("CREATE TEMP TRIGGER fail_flag BEFORE UPDATE OF target_gone_at ON reports BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    try {
      await expect(mergeUsers(spare.username, main.username, { dryRun: false })).rejects.toThrow('disk full');
      expect(snapshot()).toBe(before);
    } finally {
      db.exec('DROP TRIGGER fail_flag');
    }
  });

  it('stops on a foreign key it has no rule for, before changing anything', async () => {
    const { main, spare } = await seedPair();
    db.exec('CREATE TABLE scratch_refs (user_id TEXT REFERENCES users (id) ON DELETE CASCADE)');
    const before = snapshot();
    try {
      await expect(mergeUsers(spare.username, main.username, { dryRun: false }))
        .rejects.toThrow('No merge rule for: scratch_refs.user_id');
      expect(snapshot()).toBe(before);
    } finally {
      db.exec('DROP TABLE scratch_refs');
    }
  });

  it('stops when both accounts hold a watermark mark, since one would be lost', async () => {
    const { main, spare } = await seedPair();
    const now = new Date().toISOString();
    db.prepare('INSERT INTO watermark_marks (user_id, mark, created_at) VALUES (?, 1, ?), (?, 2, ?)')
      .run(main.id, now, spare.id, now);
    const before = snapshot();
    try {
      await expect(mergeUsers(spare.username, main.username, { dryRun: false }))
        .rejects.toThrow('Both accounts have watermark_marks.user_id');
      expect(snapshot()).toBe(before);
    } finally {
      db.exec('DELETE FROM watermark_marks');
    }
  });

  it('moves a watermark mark held only by the old account', async () => {
    const { main, spare } = await seedPair();
    db.prepare('INSERT INTO watermark_marks (user_id, mark, created_at) VALUES (?, 7, ?)')
      .run(spare.id, new Date().toISOString());
    try {
      await mergeUsers(spare.username, main.username, { dryRun: false });
      expect(rows('SELECT user_id, mark FROM watermark_marks')).toEqual([{ user_id: main.id, mark: 7 }]);
    } finally {
      db.exec('DELETE FROM watermark_marks');
    }
  });

  it('refuses the placeholder and an account merged into itself', async () => {
    const main = createUser({ username: 'wren_hallow' });

    await expect(mergeUsers(PLACEHOLDER_USERNAME, main.username)).rejects.toThrow('placeholder');
    await expect(mergeUsers(main.username, main.username)).rejects.toThrow('same account');
    await expect(mergeUsers('nobody', main.username)).rejects.toThrow("'nobody' not found");
  });

  it('never finds either account by an inexact name', async () => {
    createUser({ username: 'Jake James' });
    const other = createUser({ username: 'wren_hallow' });

    for (const typed of ['jake james', 'Jake_James', 'Jake  James', ' Jake James']) {
      await expect(mergeUsers(typed, other.username), typed).rejects.toThrow(`'${typed}' not found`);
      await expect(mergeUsers(other.username, typed), typed).rejects.toThrow(`'${typed}' not found`);
    }
  });
});

describe('a Report about the old account’s work', () => {
  const report = async (reporter, targetId) => {
    const res = await request(app).post('/api/reports').set(authHeader(reporter))
      .send({ targetKind: 'listing', targetId, category: 'spam' });
    expect(res.status).toBe(201);
  };

  const resolve = (staff, targetId) => request(app).post('/api/reports/resolve').set(authHeader(staff))
    .send({ targetKind: 'listing', targetId, outcome: 'dismissed' });

  it('follows its author into a staff account, so a mod is refused', async () => {
    const mod = createUser({ username: 'a_mod', accountType: 'mod' });
    const admin = createUser({ username: 'an_admin', accountType: 'admin' });
    const kept = createUser({ username: 'wren_staff', accountType: 'mod' });
    const spare = createUser({ username: 'wren_spare' });
    const reporter = createUser({ username: 'reporter' });
    const open = await publish(spare, 'Marsh Light');
    const closed = await publish(spare, 'Reed Hollow');
    await report(reporter, open.id);
    await report(reporter, closed.id);
    expect((await resolve(mod, closed.id)).status).toBe(200);

    const summary = await mergeUsers(spare.username, kept.username, { dryRun: false });

    expect((await resolve(mod, open.id)).status).toBe(403);
    expect(rows('SELECT status, target_author_id, target_author_username FROM reports ORDER BY status')).toEqual([
      { status: 'open', target_author_id: kept.id, target_author_username: 'wren_spare' },
      { status: 'resolved', target_author_id: kept.id, target_author_username: 'wren_spare' }
    ]);
    expect(summary.moved['reports.target_author_id']).toBe(2);
    expect((await resolve(admin, open.id)).status).toBe(200);
  });
});

describe('two Entries in one Contest', () => {
  const at = (minutes) => new Date(Date.now() + minutes * 60 * 1000).toISOString();

  const contest = (title = 'Autumn Ruins') =>
    Event.create({ type: 'contest', title, bannerText: 'Banner', body: 'Body', startsAt: at(-60), endsAt: at(60) });

  const close = (event) => db.prepare('UPDATE events SET ends_at = ? WHERE id = ?').run(at(-1), event.id);

  const enter = async (user, event, name) => {
    const res = await request(app).post('/api/worlds').set(authHeader(user))
      .send(worldPayload({ name, contestEventId: event.id }));
    expect(res.status).toBe(201);
    return res.body.data;
  };

  const withdraw = (user, id) => request(app).delete(`/api/worlds/${id}/contest`).set(authHeader(user));

  /** Both accounts of one author, each with an Entry in the same running Contest. */
  const enterBoth = async () => {
    const main = createUser({ username: 'wren_hallow' });
    const spare = createUser({ username: 'wren_spare' });
    const event = contest();
    const mainEntry = await enter(main, event, 'Sedge Landing');
    const spareEntry = await enter(spare, event, 'Marsh Light');
    return { main, spare, event, mainEntry, spareEntry };
  };

  const REFUSAL = '"Autumn Ruins": "Marsh Light" by wren_spare and "Sedge Landing" by wren_hallow';

  /** The dry run and the real run refuse in the same words, and nothing changes. */
  const expectRefused = async ({ main, spare }, text = REFUSAL) => {
    const before = snapshot();
    await expect(mergeUsers(spare.username, main.username)).rejects.toThrow(text);
    await expect(mergeUsers(spare.username, main.username, { dryRun: false })).rejects.toThrow(text);
    expect(snapshot()).toBe(before);
  };

  it('refuses while the Contest runs, and works once one Entry is withdrawn', async () => {
    const pair = await enterBoth();
    await expectRefused(pair);

    expect((await withdraw(pair.spare, pair.spareEntry.id)).status).toBe(200);
    await mergeUsers(pair.spare.username, pair.main.username, { dryRun: false });

    expect(rows('SELECT id, author_id FROM worlds WHERE contest_event_id = ?', pair.event.id))
      .toEqual([{ id: pair.mainEntry.id, author_id: pair.main.id }]);
  });

  it('refuses in Judging, and works once one Entry is withdrawn', async () => {
    const pair = await enterBoth();
    close(pair.event);
    await expectRefused(pair);

    expect((await withdraw(pair.main, pair.mainEntry.id)).status).toBe(200);
    await mergeUsers(pair.spare.username, pair.main.username, { dryRun: false });

    expect(rows('SELECT id, author_id FROM worlds WHERE contest_event_id = ?', pair.event.id))
      .toEqual([{ id: pair.spareEntry.id, author_id: pair.main.id }]);
  });

  it('counts a quarantined Entry', async () => {
    const pair = await enterBoth();
    const admin = createUser({ username: 'an_admin', accountType: 'admin' });
    const quarantined = await request(app).put(`/api/worlds/${pair.spareEntry.id}/quarantine`)
      .set(authHeader(admin)).send({});
    expect(quarantined.status).toBe(200);

    await expectRefused(pair);
  });

  it('counts an Entry that is waiting for review', async () => {
    const admin = createUser({ username: 'an_admin', accountType: 'admin' });
    await request(app).put('/api/settings/listing_review').set(authHeader(admin)).send({ value: true });
    const pair = await enterBoth();
    expect(rows('SELECT DISTINCT moderation_state FROM worlds')).toEqual([{ moderation_state: 'pending' }]);

    await expectRefused(pair);
  });

  it('names every Contest the two accounts share', async () => {
    const pair = await enterBoth();
    close(pair.event);
    const second = contest('Winter Marsh');
    await enter(pair.main, second, 'Frost Sedge');
    await enter(pair.spare, second, 'Ice Light');

    await expectRefused(pair);
    await expectRefused(pair, '"Winter Marsh": "Ice Light" by wren_spare and "Frost Sedge" by wren_hallow');
  });

  it('ignores a canceled Contest that still holds Entries', async () => {
    const pair = await enterBoth();
    // A cancel releases the Entries today; an older one could leave them.
    db.prepare('UPDATE events SET cancelled_at = ? WHERE id = ?').run(at(0), pair.event.id);

    await mergeUsers(pair.spare.username, pair.main.username, { dryRun: false });

    expect(rows('SELECT id FROM users WHERE id = ?', pair.spare.id)).toEqual([]);
  });

  it('merges two accounts that share a Decided Contest, and keeps both Entries and both Places', async () => {
    const pair = await enterBoth();
    close(pair.event);
    const judge = createUser({ username: 'a_judge', accountType: 'admin' });
    const announced = await request(app).put(`/api/events/${pair.event.id}/results`).set(authHeader(judge))
      .send({ placements: [{ place: 1, worldId: pair.mainEntry.id }, { place: 2, worldId: pair.spareEntry.id }] });
    expect(announced.status).toBe(200);

    await mergeUsers(pair.spare.username, pair.main.username, { dryRun: false });

    expect(rows('SELECT author_id FROM worlds WHERE contest_event_id = ?', pair.event.id))
      .toEqual([{ author_id: pair.main.id }, { author_id: pair.main.id }]);
    expect(rows('SELECT place, world_id, author_name FROM event_placements ORDER BY place')).toEqual([
      { place: 1, world_id: pair.mainEntry.id, author_name: 'wren_hallow' },
      { place: 2, world_id: pair.spareEntry.id, author_name: 'wren_hallow' }
    ]);
  });
});

describe('an account that changes after the tool looked it up', () => {
  afterEach(() => vi.restoreAllMocks());

  /** Run `change` right after the tool's last lookup by name. */
  const afterLookup = (change) => {
    const find = User.findByUsername;
    let lookups = 0;
    vi.spyOn(User, 'findByUsername').mockImplementation((name) => {
      const row = find(name);
      lookups += 1;
      if (lookups === 2) change();
      return row;
    });
  };

  it('merges under the kept account’s new name', async () => {
    const { main, spare } = await seedPair();
    afterLookup(() => db.prepare("UPDATE users SET username = 'wren_new' WHERE id = ?").run(main.id));

    const summary = await mergeUsers(spare.username, main.username, { dryRun: false });

    expect(summary.into).toBe('wren_new');
    expect(rows('SELECT author_name FROM event_placements')).toEqual([{ author_name: 'wren_new' }]);
    expect(rows("SELECT target_username FROM audit_log WHERE action = 'account_merged'"))
      .toEqual([{ target_username: 'wren_new' }]);
  });

  it('puts the kept account’s new name on the Podium and in the results Notice', async () => {
    const event = await announce([1, 'Sedge Landing', 'wren_spare']);
    const main = createUser({ username: 'wren_hallow' });
    afterLookup(() => db.prepare("UPDATE users SET username = 'wren_new' WHERE id = ?").run(main.id));

    await mergeUsers('wren_spare', 'wren_hallow', { dryRun: false });

    expect(Event.placements(event.id)[0].author_name).toBe('wren_new');
    const [notice] = rows('SELECT body FROM messages WHERE id = ?', Event.findById(event.id).results_message_id);
    expect(notice.body).toContain('Sedge Landing by wren_new');
  });

  it('logs the old account under its new name', async () => {
    const { main, spare } = await seedPair();
    afterLookup(() => db.prepare("UPDATE users SET username = 'spare_new' WHERE id = ?").run(spare.id));

    const summary = await mergeUsers(spare.username, main.username, { dryRun: false });

    expect(summary.from).toBe('spare_new');
    expect(rows("SELECT snippet FROM audit_log WHERE action = 'account_merged'")).toEqual([{ snippet: 'spare_new' }]);
  });

  it('refuses when the kept account is gone', async () => {
    const main = createUser({ username: 'wren_hallow' });
    const spare = createUser({ username: 'wren_spare' });
    afterLookup(() => db.prepare('DELETE FROM users WHERE id = ?').run(main.id));

    await expect(mergeUsers(spare.username, main.username, { dryRun: false })).rejects.toThrow('no longer exists');

    expect(rows('SELECT id FROM users WHERE id = ?', spare.id)).toHaveLength(1);
  });
});
