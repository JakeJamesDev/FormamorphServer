import { describe, it, expect, afterEach, vi } from 'vitest';
import { createRequire } from 'module';
import fs from 'fs';
import path from 'path';
import { app, request, db, paths } from './context.js';
import { createUser, seedUsers, authHeader, worldPayload } from './helpers.js';

const require = createRequire(import.meta.url);
const World = require('../src/models/World');
const { removeRows, removeFiles } = require('../src/models/ListingRemoval');
const { sweepQuarantine } = require('../src/utils/sweepQuarantine');
const { eraseUser } = require('../src/utils/eraseUser');

/** Listing removal: the module's rules first, then the wiring of the callers that run it. */

const EXPIRED = '2000-01-01T00:00:00.000Z';

const staffUser = () => createUser({ accountType: 'admin' });

const publish = async (author, over = {}) => {
  const res = await request(app).post('/api/worlds').set(authHeader(author)).send(worldPayload(over));
  expect(res.status).toBe(201);
  return res.body.data.id;
};

const comment = async (worldId, user) => {
  const res = await request(app).post(`/api/worlds/${worldId}/comments`).set(authHeader(user)).send({ content: 'Buy boots' });
  expect(res.status).toBe(201);
  return res.body.data.id;
};

const report = async (targetKind, targetId, user) => {
  const res = await request(app).post('/api/reports').set(authHeader(user)).send({ targetKind, targetId, category: 'spam' });
  expect(res.status).toBe(201);
};

const rowOf = (id) => db.prepare('SELECT * FROM worlds WHERE id = ?').get(id);
const isGone = (targetId) => Boolean(db.prepare('SELECT target_gone_at FROM reports WHERE target_id = ?').get(targetId).target_gone_at);
const userRow = (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(id);
const removalEntries = (action) => db.prepare('SELECT * FROM audit_log WHERE action = ? ORDER BY id').all(action);
const remove = (id, user) => request(app).delete(`/api/worlds/${id}`).set(authHeader(user));
const expire = (id) => db.prepare('UPDATE worlds SET quarantined_at = ?, quarantine_expires_at = ? WHERE id = ?').run(EXPIRED, EXPIRED, id);

/** A listing with a reported comment, itself reported too. */
const reported = async () => {
  const author = createUser();
  const id = await publish(author);
  const [commenter, reporter] = seedUsers(2, `reader-${id}`);
  const commentId = await comment(id, commenter);
  await report('listing', id, reporter);
  await report('comment', commentId, reporter);
  return { id, author, commentId };
};

/**
 * A Supporter-only listing with every kind of file it can own: `files` maps each kind to its paths.
 *
 * The flag, the pending update and the files are written directly: removal reads names, never content, and the
 * real routes process images for seconds. The pending-update and Supporter suites cover the real ones.
 */
const withEveryFile = async () => {
  const listing = await reported();
  const { id } = listing;
  const row = rowOf(id);
  const pending = [`pending-${id}.json`, `pending-${id}.png`];
  const cached = [`processed-${id}-v1-r1-a.json`, `processed-${id}-v1-r1-b.json`];
  const files = {
    content: [path.join(paths.SUPPORTER_PRIVATE_DIR, row.content_file)],
    thumbnail: [path.join(paths.THUMBNAILS_DIR, row.thumbnail_file)],
    'pending update': pending.map((name) => path.join(paths.PENDING_DIR, name)),
    'cached copy': cached.map((name) => path.join(paths.SUPPORTER_PRIVATE_DIR, name))
  };

  fs.renameSync(path.join(paths.WORLDS_DIR, row.content_file), files.content[0]);
  for (const file of [...files['pending update'], ...files['cached copy']]) fs.writeFileSync(file, 'held');
  db.prepare('UPDATE worlds SET supporter_only = 1 WHERE id = ?').run(id);
  db.prepare(`
    INSERT INTO pending_updates (world_id, fields, changelog, content_file, thumbnail_file, submitted_at, queued_at)
    VALUES (?, '{}', '[]', ?, ?, ?, ?)
  `).run(id, ...pending, EXPIRED, EXPIRED);

  return { ...listing, files, allFiles: Object.values(files).flat() };
};

const existing = (files) => files.filter((file) => fs.existsSync(file));

/** Make a file undeletable the way a disk can: a directory holds its name, and unlink refuses it. */
const block = (file) => {
  fs.unlinkSync(file);
  fs.mkdirSync(file);
};

/** Fail a statement inside the removal, as a database error would. */
const failOn = (statement) =>
  db.exec(`CREATE TEMP TRIGGER fail_removal BEFORE ${statement} BEGIN SELECT RAISE(ABORT, 'disk full'); END`);

/** Run `action` once, when the first file delete starts, and still delete the file. */
const onFirstFileDelete = (action) => {
  const { unlink } = fs.promises;
  return vi.spyOn(fs.promises, 'unlink').mockImplementationOnce((file) => {
    action();
    return unlink(file);
  });
};

afterEach(() => {
  vi.restoreAllMocks();
  db.exec('DROP TRIGGER IF EXISTS fail_removal');
});

describe('Remove rows and Remove files', () => {
  it('takes the row and every kind of file', async () => {
    const { id, allFiles } = await withEveryFile();
    expect(existing(allFiles)).toHaveLength(6);

    const removal = removeRows([id]);

    expect(rowOf(id)).toBeUndefined();
    expect(removal.rows.map((row) => row.id)).toEqual([id]);
    expect(existing(allFiles)).toHaveLength(6);

    await removeFiles(removal);

    expect(existing(allFiles)).toEqual([]);
  });

  it('takes the content of a listing in the public area', async () => {
    const id = await publish(createUser());
    const content = path.join(paths.WORLDS_DIR, rowOf(id).content_file);
    expect(fs.existsSync(content)).toBe(true);

    await removeFiles(removeRows([id]));

    expect(fs.existsSync(content)).toBe(false);
  });

  it('flags open Reports on the listing and its comments, and no others', async () => {
    const gone = await reported();
    const other = await reported();
    const resolved = await reported();
    db.prepare("UPDATE reports SET status = 'resolved' WHERE target_id IN (?, ?)").run(resolved.id, resolved.commentId);

    removeRows([gone.id, resolved.id]);

    expect([gone.id, gone.commentId].map(isGone)).toEqual([true, true]);
    expect([other.id, other.commentId, resolved.id, resolved.commentId].map(isGone)).toEqual([false, false, false, false]);
  });

  it('removes several listings in one call, and leaves out one that was already gone', async () => {
    const first = await withEveryFile();
    const second = await withEveryFile();
    const kept = await withEveryFile();
    const before = await reported();
    removeRows([before.id]);
    db.prepare('UPDATE reports SET target_gone_at = NULL').run();

    const removal = removeRows([first.id, before.id, second.id, first.id]);
    await removeFiles(removal);

    expect(removal.rows.map((row) => row.id)).toEqual([first.id, second.id]);
    expect(existing([...first.allFiles, ...second.allFiles])).toEqual([]);
    expect(isGone(before.id)).toBe(false);
    expect(rowOf(kept.id)).toBeTruthy();
    expect(existing(kept.allFiles)).toHaveLength(6);
  });

  it.each(['content', 'thumbnail', 'pending update', 'cached copy'])('logs a %s that cannot be deleted and still deletes the rest', async (kind) => {
    const { id, files, allFiles } = await withEveryFile();
    const [stuck] = files[kind];
    block(stuck);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});

    await removeFiles(removeRows([id]));

    expect(rowOf(id)).toBeUndefined();
    expect(existing(allFiles)).toEqual([stuck]);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toContain(id);
    expect(log.mock.calls[0][0]).toContain(path.basename(stuck));
  });

  it('logs the listing when its cached copies cannot be listed, and goes on to the next listing', async () => {
    const first = await withEveryFile();
    const second = await withEveryFile();
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(fs.promises, 'readdir').mockRejectedValueOnce(new Error('EMFILE'));

    await removeFiles(removeRows([first.id, second.id]));

    expect(existing(first.allFiles)).toEqual(first.files['cached copy']);
    expect(existing(second.allFiles)).toEqual([]);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toContain(first.id);
  });

  it('says nothing about a file that is already gone', async () => {
    const { id, files } = await withEveryFile();
    fs.unlinkSync(files.thumbnail[0]);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});

    await removeFiles(removeRows([id]));

    expect(log).not.toHaveBeenCalled();
  });

  it.each([
    ['row delete', 'DELETE ON worlds', 'id'],
    ['Report flag', 'UPDATE OF target_gone_at ON reports', 'target_id']
  ])('changes nothing when a %s fails part way', async (_step, statement, column) => {
    const first = await withEveryFile();
    const second = await withEveryFile();
    // Only the second listing fails, so the first one's work is there to roll back.
    failOn(`${statement} WHEN OLD.${column} = '${second.id}'`);

    expect(() => removeRows([first.id, second.id])).toThrow('disk full');

    for (const { id, commentId, allFiles } of [first, second]) {
      expect(rowOf(id)).toBeTruthy();
      expect(existing(allFiles)).toHaveLength(6);
      expect([id, commentId].map(isGone)).toEqual([false, false]);
    }
  });

  it("changes nothing when the caller's transaction rolls back", async () => {
    const { id, commentId, allFiles } = await withEveryFile();

    expect(() => db.transaction(() => {
      expect(removeRows([id]).rows).toHaveLength(1);
      throw new Error('caller failed');
    })()).toThrow('caller failed');

    expect(rowOf(id)).toBeTruthy();
    expect(db.prepare('SELECT 1 FROM pending_updates WHERE world_id = ?').get(id)).toBeTruthy();
    expect(existing(allFiles)).toHaveLength(6);
    expect([id, commentId].map(isGone)).toEqual([false, false]);
  });
});

describe('the delete route', () => {
  it.each([
    ['an author\'s delete', (author) => author],
    ['a staff takedown', staffUser]
  ])('flags the Reports on %s', async (_who, actorFor) => {
    const { id, author, commentId } = await reported();

    expect((await remove(id, actorFor(author))).status).toBe(200);

    expect([id, commentId].map(isGone)).toEqual([true, true]);
  });

  it('answers success when a file cannot be deleted', async () => {
    const { id, author, files, allFiles } = await withEveryFile();
    block(files.content[0]);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});

    expect((await remove(id, author)).status).toBe(200);

    expect(rowOf(id)).toBeUndefined();
    expect(existing(allFiles)).toEqual(files.content);
    expect(log.mock.calls[0][0]).toContain(id);
  });

  it('answers 404 to the second of two deletes at once, and logs one', async () => {
    const { id, author } = await reported();

    const answers = await Promise.all([remove(id, author), remove(id, author)]);

    expect(answers.map((res) => res.status).sort()).toEqual([200, 404]);
    expect(removalEntries('listing_deleted')).toHaveLength(1);
  });

  it('answers 404 with no entry when another process took the row after the permission check', async () => {
    const { id, author } = await reported();
    const row = rowOf(id);
    db.prepare('DELETE FROM worlds WHERE id = ?').run(id);
    vi.spyOn(World, 'findById').mockReturnValueOnce(row);

    const res = await remove(id, author);

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ success: false, error: 'World not found' });
    expect(removalEntries('listing_deleted')).toEqual([]);
  });

  it('writes its entry before the first file delete', async () => {
    const { id, author } = await reported();
    let written;
    onFirstFileDelete(() => { written = removalEntries('listing_deleted').length; });

    await remove(id, author);

    expect(written).toBe(1);
  });
});

describe('Erasure', () => {
  /**
   * An account with a reported profile, an approved and a pending listing that each carry a reported comment,
   * and a reported comment on someone else's reported listing.
   */
  const leaver = async () => {
    const elsewhere = await reported();
    const approved = await reported();
    const { author } = approved;
    const pending = { id: await publish(author) };
    const [commenter, reporter] = seedUsers(2, `reader-${pending.id}`);
    pending.commentId = await comment(pending.id, commenter);
    await report('listing', pending.id, reporter);
    await report('comment', pending.commentId, reporter);
    db.prepare("UPDATE worlds SET moderation_state = 'pending' WHERE id = ?").run(pending.id);
    const ownComment = await comment(elsewhere.id, author);
    await report('comment', ownComment, reporter);
    await report('profile', author.id, reporter);

    return { user: userRow(author.id), approved, pending, ownComment };
  };

  const flagged = () => db.prepare('SELECT target_id FROM reports WHERE target_gone_at IS NOT NULL')
    .all().map((row) => row.target_id).sort();

  it('flags the Reports on everything it deletes when the content goes', async () => {
    const { user, approved, pending, ownComment } = await leaver();

    await eraseUser(user, { removeContent: true });

    expect(flagged()).toEqual(
      [user.id, approved.id, approved.commentId, pending.id, pending.commentId, ownComment].sort()
    );
  });

  it('flags the Reports on the profile and the unapproved listings only, when the content is kept', async () => {
    const { user, approved, pending } = await leaver();

    await eraseUser(user, { removeContent: false });

    expect(flagged()).toEqual([user.id, pending.id, pending.commentId].sort());
    expect(rowOf(approved.id)).toBeTruthy();
    expect(rowOf(pending.id)).toBeUndefined();
  });

  it('writes its entry before the first file delete', async () => {
    const author = createUser();
    await publish(author);
    let written;
    onFirstFileDelete(() => { written = removalEntries('account_deleted').length; });

    await eraseUser(userRow(author.id), { removeContent: true });

    expect(written).toBe(1);
  });

  it('leaves rows, files and Reports as they were when it fails part way', async () => {
    const { id, author, commentId, allFiles } = await withEveryFile();
    const [reporter] = seedUsers(1, 'profile-reader');
    await report('profile', author.id, reporter);
    // The account row goes last, so every earlier step is there to roll back.
    failOn(`DELETE ON users WHEN OLD.id = '${author.id}'`);
    const user = userRow(author.id);

    await expect(eraseUser(user, { removeContent: true })).rejects.toThrow('disk full');

    expect(rowOf(id)).toBeTruthy();
    expect(db.prepare('SELECT 1 FROM pending_updates WHERE world_id = ?').get(id)).toBeTruthy();
    expect(existing(allFiles)).toHaveLength(6);
    expect([id, commentId, author.id].map(isGone)).toEqual([false, false, false]);
  });
});

describe('the Quarantine sweep', () => {
  it('flags the Reports on what it removes', async () => {
    const { id, commentId } = await reported();
    expire(id);

    expect(await sweepQuarantine()).toBe(1);

    expect([id, commentId].map(isGone)).toEqual([true, true]);
  });

  it('counts and logs one removal when two sweeps overlap', async () => {
    const author = createUser();
    expire(await publish(author, { name: 'Sedge Landing' }));

    const counts = await Promise.all([sweepQuarantine(), sweepQuarantine()]);

    expect(counts[0] + counts[1]).toBe(1);
    expect(removalEntries('quarantine_expired')).toMatchObject([
      { target_name: 'Sedge Landing', target_username: author.username, actor_username: null }
    ]);
  });

  it('leaves out a listing that another sweep took while this one was on its list', async () => {
    for (const name of ['Sedge Landing', 'Ashfall']) expire(await publish(createUser(), { name }));

    const counts = await Promise.all([sweepQuarantine(), sweepQuarantine()]);

    expect(counts).toEqual([1, 1]);
    expect(removalEntries('quarantine_expired').map((entry) => entry.target_name).sort()).toEqual(['Ashfall', 'Sedge Landing']);
  });

  it('writes its entry before the first file delete', async () => {
    expire(await publish(createUser()));
    let written;
    onFirstFileDelete(() => { written = removalEntries('quarantine_expired').length; });

    await sweepQuarantine();

    expect(written).toBe(1);
  });

  it.each([
    ['released', (id) => World.release(id)],
    ['given a later deadline', (id) => World.quarantine(id, 7)]
  ])('leaves a listing that was %s after its first read', async (_what, change) => {
    const ids = [await publish(createUser()), await publish(createUser())];
    ids.forEach(expire);
    // The sweep's own order is the table's, so whichever listing is still there is the one left to do.
    let left;
    onFirstFileDelete(() => {
      left = ids.find(rowOf);
      change(left);
    });

    expect(await sweepQuarantine()).toBe(1);

    expect(ids.filter(rowOf)).toEqual([left]);
    expect(fs.existsSync(path.join(paths.WORLDS_DIR, rowOf(left).content_file))).toBe(true);
    expect(removalEntries('quarantine_expired')).toHaveLength(1);
  });

  it('deletes a thumbnail that was replaced after its first read', async () => {
    const ids = [await publish(createUser()), await publish(createUser())];
    ids.forEach(expire);
    const replacement = path.join(paths.THUMBNAILS_DIR, 'replacement.png');
    onFirstFileDelete(() => {
      const left = ids.find(rowOf);
      fs.renameSync(path.join(paths.THUMBNAILS_DIR, rowOf(left).thumbnail_file), replacement);
      db.prepare('UPDATE worlds SET thumbnail_file = ? WHERE id = ?').run('replacement.png', left);
    });

    expect(await sweepQuarantine()).toBe(2);

    expect(fs.existsSync(replacement)).toBe(false);
  });

  it('goes on to the next listing when one fails', async () => {
    const [stuck, next] = [await publish(createUser()), await publish(createUser())];
    [stuck, next].forEach(expire);
    failOn(`DELETE ON worlds WHEN OLD.id = '${stuck}'`);
    vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(await sweepQuarantine()).toBe(1);

    expect([stuck, next].filter(rowOf)).toEqual([stuck]);
  });
});
