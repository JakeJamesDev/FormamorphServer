import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';
import { app, request, db } from './context.js';
import { createUser } from './helpers.js';
import { account, announce, editPodium, erase, rename } from './accountFlows.js';

const require = createRequire(import.meta.url);
const { mergeUsers } = require('../src/utils/mergeUsers');
const { PLACEHOLDER_ID, PLACEHOLDER_USERNAME } = require('../src/config/accountDeletion');

/**
 * A Podium after its winners are renamed, merged or erased. Each Place follows its author's account, so a
 * name that changes hands changes nothing on it.
 */

const readEvent = (event) => request(app).get(`/api/events/${event.id}`);

/** The public Podium as `Listing by author` lines. */
const podium = async (event) => (await readEvent(event)).body.data.placements
  .map(({ worldName, authorName }) => `${worldName} by ${authorName}`);

const places = (event) => db
  .prepare('SELECT world_id, author_id, author_name FROM event_placements WHERE event_id = ? ORDER BY place, position')
  .all(event.id);

describe('the author’s account on a Place', () => {
  it('is stored by an announce and by an edit, and is in no reply', async () => {
    const event = await announce([1, 'Sedge Landing', 'wren_hallow'], [2, 'Marsh Light', 'marrowlark']);
    const [wren, lark] = [account('wren_hallow'), account('marrowlark')];
    const [first, second] = places(event);
    expect([first.author_id, second.author_id]).toEqual([wren.id, lark.id]);

    const edited = await editPodium(event, [{ place: 1, worldId: second.world_id }, { place: 2, worldId: first.world_id }]);

    expect(edited.status).toBe(200);
    expect(places(event).map((place) => place.author_id)).toEqual([lark.id, wren.id]);
    for (const { body } of [edited, await readEvent(event), await request(app).get('/api/events')]) {
      expect(JSON.stringify(body)).toContain('Marsh Light');
      for (const { id } of [wren, lark]) expect(JSON.stringify(body)).not.toContain(id);
    }
  });
});

describe('a winner who is renamed', () => {
  it('shows under the new name', async () => {
    const event = await announce([1, 'Sedge Landing', 'wren_hallow'], [2, 'Marsh Light', 'marrowlark']);

    await rename(account('wren_hallow'), 'wren_chosen');

    expect(await podium(event)).toEqual(['Sedge Landing by wren_chosen', 'Marsh Light by marrowlark']);
  });

  it.each([['kept', false], ['deleted', true]])('leaves neither name after an Erasure with content %s', async (_label, deleteContent) => {
    const event = await announce([1, 'Sedge Landing', 'wren_hallow'], [2, 'Marsh Light', 'marrowlark']);
    const winner = account('wren_hallow');
    await rename(winner, 'wren_chosen');

    await erase(winner, deleteContent);

    expect(await podium(event)).toEqual([`Sedge Landing by ${PLACEHOLDER_USERNAME}`, 'Marsh Light by marrowlark']);
    expect(places(event)[0].author_id).toBe(PLACEHOLDER_ID);
  });

  it('keeps the Place when another account takes the old name and is erased', async () => {
    const event = await announce([1, 'Sedge Landing', 'wren_hallow']);
    await rename(account('wren_hallow'), 'wren_chosen');

    await erase(createUser({ username: 'wren_hallow' }));

    expect(await podium(event)).toEqual(['Sedge Landing by wren_chosen']);
  });
});

describe('another account with the name that a Place still holds', () => {
  // An older release renames without the Podium, so after a rollback a Place can hold a name that is free again.
  it.each([
    ['renamed', (other) => rename(other, 'someone_new')],
    ['merged away', (other) => mergeUsers(other.username, createUser({ username: 'kept_one' }).username, { dryRun: false })],
    ['erased', (other) => erase(other)]
  ])('changes nothing on it when it is %s', async (_label, operate) => {
    const event = await announce([1, 'Sedge Landing', 'wren_hallow']);
    const winner = account('wren_hallow');
    db.prepare("UPDATE users SET username = 'wren_chosen' WHERE id = ?").run(winner.id);
    const before = places(event);

    await operate(createUser({ username: 'wren_hallow' }));

    expect(before[0]).toMatchObject({ author_id: winner.id, author_name: 'wren_hallow' });
    expect(places(event)).toEqual(before);
  });
});

describe('two winners who are merged', () => {
  it('keep both Places under the kept account, and the dry run counts the same', async () => {
    const event = await announce([1, 'Sedge Landing', 'wren_hallow'], [2, 'Marsh Light', 'wren_spare'], [3, 'Fen', 'marrowlark']);
    const second = await announce([1, 'Frost Sedge', 'wren_third']);
    const kept = account('wren_hallow');
    await mergeUsers('wren_third', 'wren_spare', { dryRun: false });
    const before = [...places(event), ...places(second)];

    const planned = await mergeUsers('wren_spare', 'wren_hallow');
    expect([...places(event), ...places(second)]).toEqual(before);
    const done = await mergeUsers('wren_spare', 'wren_hallow', { dryRun: false });

    expect([planned.placements, done.placements]).toEqual([2, 2]);
    expect(await podium(event)).toEqual(['Sedge Landing by wren_hallow', 'Marsh Light by wren_hallow', 'Fen by marrowlark']);
    expect(await podium(second)).toEqual(['Frost Sedge by wren_hallow']);
    expect([places(event)[1].author_id, places(second)[0].author_id]).toEqual([kept.id, kept.id]);
  });
});

describe('a Podium edit after an Erasure', () => {
  it('works, and keeps the Place with the Placeholder', async () => {
    const event = await announce([1, 'Sedge Landing', 'wren_hallow'], [2, 'Marsh Light', 'marrowlark']);
    await erase(account('wren_hallow'));
    const [erased, other] = places(event);

    const edited = await editPodium(event, [{ place: 1, worldId: other.world_id }, { place: 2, worldId: erased.world_id }]);

    expect(edited.status).toBe(200);
    expect(await podium(event)).toEqual(['Marsh Light by marrowlark', `Sedge Landing by ${PLACEHOLDER_USERNAME}`]);
    expect(places(event)[1].author_id).toBe(PLACEHOLDER_ID);
  });
});
