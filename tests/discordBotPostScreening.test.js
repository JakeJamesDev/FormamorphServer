import { beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'module';
import { db } from './context.js';
import { ANNA, BEN, BOT, USER, post, reset } from './discordBotAdmissionFixtures.js';

const require = createRequire(import.meta.url);
const DiscordHelpLog = require('../src/models/DiscordHelpLog');
const { createPostScreening, takesPlace } = require('../src/discordBot/postScreening');
const { keptReadings } = require('../src/discordBot/images');

const AUTHORS = { user: USER, asker: ANNA, member: BEN, bot: BOT };
const CLEAN = { status: 'verdict', verdict: { explicit: false } };
const EXPLICIT = { status: 'verdict', verdict: { explicit: true } };
const UNUSABLE = { status: 'unusable' };
const ERROR = { status: 'error' };
const REFUSED = { status: 'refused' };
const ONE = { id: '700000000000000001' };
const TWO = { id: '700000000000000002' };
const READ_ONE = { images: ['port 1234'], notRead: 0, ids: [ONE.id] };
const READ_BOTH = { images: ['port 1234', 'port 4321'], notRead: 0, ids: [ONE.id, TWO.id] };

beforeEach(reset);

/** Post screening over the scratch log. `check(row, role)` gives each check's result, and `mayCall()` is the meter's probe. */
const make = ({ check = () => CLEAN, mayCall = () => true } = {}) => {
  const checked = [];
  const screening = createPostScreening({
    settings: () => ({ userId: USER }),
    checkPost: async (row, role) => {
      checked.push([row.messageId, role]);
      return check(row, role);
    },
    probe: mayCall
  });

  return { ...screening, checked };
};

/** A stored post with a verdict and a count, as `{ messageId, role }`. */
const stored = (role, { screen = null, failures = 0, transcription = null, ...event } = {}) => {
  const { id } = post(1, { authorId: AUTHORS[role], ...event });
  db.prepare('UPDATE discord_help_log SET screen = ?, screen_failures = ?, transcription = ? WHERE message_id = ?')
    .run(screen, failures, transcription && JSON.stringify(transcription), id);

  return { messageId: id, role };
};
const verdictOf = ({ messageId }) => {
  const { screen, screenFailures } = DiscordHelpLog.get(messageId);

  return [screen, screenFailures];
};
const contents = (posts) => posts.map(({ content }) => content);
const edit = (screening, { messageId }, { content = DiscordHelpLog.get(messageId).content, images = [] } = {}) => (
  screening.onEdit(messageId, content, images.length, (before) => keptReadings(before, { ids: images.map(({ id }) => id), total: images.length }))
);

/** What each ask gives for a post: `now` without a check, `unchecked` when one with no verdict counts too, and `checks` by an answer. */
const READ = { now: true, unchecked: true, checks: 0, after: true, place: true };
const HIDDEN = { now: false, unchecked: false, checks: 0, after: false, place: false };
const OPEN = { now: false, unchecked: false, checks: 1, after: true, place: true };
const TABLE = [
  ['user', 'none', READ], ['user', 'clean', READ], ['user', 'explicit', HIDDEN],
  ['user', 'failed 0', READ], ['user', 'failed 1', READ], ['user', 'failed 3', READ],
  ['asker', 'none', { ...OPEN, unchecked: true }], ['asker', 'clean', READ], ['asker', 'explicit', HIDDEN],
  ['asker', 'failed 0', OPEN], ['asker', 'failed 1', OPEN], ['asker', 'failed 3', HIDDEN],
  ['member', 'none', { ...OPEN, unchecked: true }], ['member', 'clean', READ], ['member', 'explicit', HIDDEN],
  ['member', 'failed 0', OPEN], ['member', 'failed 1', OPEN], ['member', 'failed 3', HIDDEN],
  ['bot', 'none', READ], ['bot', 'clean', READ], ['bot', 'explicit', READ],
  ['bot', 'failed 0', READ], ['bot', 'failed 1', READ], ['bot', 'failed 3', READ]
];

describe('a post of each role with each verdict', () => {
  it.each(TABLE)('%s, %s', async (role, verdict, expected) => {
    const [screen, failures = 0] = verdict.split(' ');
    const asked = stored(role, { screen: screen === 'none' ? null : screen, failures: Number(failures) });
    const screening = make();
    const place = takesPlace({ ...DiscordHelpLog.get(asked.messageId), role });
    const now = screening.visible([asked]).length === 1;
    const unchecked = screening.visible([asked], { withUnchecked: true }).length === 1;
    const before = screening.checked.length;
    const { posts, state } = await screening.screen([asked]);

    expect({ now, unchecked, checks: screening.checked.length, after: posts.length === 1, place }).toEqual(expected);
    expect([before, state]).toEqual([0, 'done']);
  });

  it('gives the check the role, and the models the text with its readings', async () => {
    const asked = stored('member', { content: 'It stops here', transcription: READ_ONE });
    const screening = make();

    expect((await screening.screen([asked])).posts)
      .toEqual([{ ...asked, content: 'It stops here', transcription: READ_ONE }]);
    expect(screening.checked).toEqual([[asked.messageId, 'member']]);
  });

  it.each([
    [null, 0],
    ['failed', 1],
    ['failed', 3]
  ])('needs no check of a player\'s post with only unread images: %s, %i', async (screen, failures) => {
    const asked = stored('asker', { content: '', images: [ONE], screen, failures });
    const screening = make();

    expect(takesPlace({ ...DiscordHelpLog.get(asked.messageId), role: 'asker' })).toBe(true);
    expect((await screening.screen([asked])).posts).toEqual([{ ...asked, content: '', transcription: { images: [], notRead: 1 } }]);
    expect(screening.checked).toEqual([]);
  });

  it('leaves out a post that holds nothing', () => {
    const empty = stored('asker', { content: ' ' });

    expect(takesPlace({ ...DiscordHelpLog.get(empty.messageId), role: 'asker' })).toBe(false);
    expect(make().visible([empty])).toEqual([]);
  });
});

describe('the count of failed checks', () => {
  it.each([
    ['a billed check with no usable verdict', UNUSABLE, 'failed', 1],
    ['an API error', ERROR, null, 0]
  ])('after %s', async (name, result, screen, count) => {
    const asked = stored('asker');

    expect(await make({ check: () => result }).screen([asked])).toEqual({ posts: [], state: 'open' });
    expect(verdictOf(asked)).toEqual([screen, count]);
  });

  it.each([
    ['the probe', { mayCall: () => false }, 0],
    ['the meter during the call', { check: () => REFUSED }, 1]
  ])('takes nothing from a check that %s refuses', async (name, options, checks) => {
    const asked = stored('asker', { screen: 'failed', failures: 1 });
    const screening = make(options);

    expect(await screening.screen([asked])).toEqual({ posts: [], state: 'refused' });
    expect([verdictOf(asked), screening.checked.length]).toEqual([['failed', 1], checks]);
  });

  it('asks the probe for the check role alone', async () => {
    const asked = [];
    await make({ mayCall: (roles) => asked.push(roles) }).screen([stored('asker')]);

    expect(asked).toEqual([['check']]);
  });

  it('gives a post up at the third failure, for every reader of it', async () => {
    const asked = stored('asker');
    const answers = make({ check: () => UNUSABLE });
    const states = [];
    for (let answer = 0; answer < 2; answer += 1) states.push((await answers.screen([asked])).state);
    // A reader that checks in turn shares the count.
    await answers.screen([asked], { inTurn: true });
    states.push((await answers.screen([asked])).state);

    expect(states).toEqual(['open', 'open', 'done']);
    expect(answers.checked).toHaveLength(3);
    expect(verdictOf(asked)).toEqual(['failed', 3]);
  });

  it('gives no post up without a failed verdict', async () => {
    const asked = stored('asker', { failures: 3 });

    expect((await make().screen([asked])).posts).toHaveLength(1);
    expect(verdictOf(asked)).toEqual(['clean', 3]);
  });

  it('stays below the limit after an API error of the third try', async () => {
    const asked = stored('asker', { screen: 'failed', failures: 2 });

    expect((await make({ check: () => ERROR }).screen([asked])).state).toBe('open');
    expect((await make().screen([asked])).posts).toHaveLength(1);
  });
});

describe('an edit', () => {
  it.each(['clean', 'explicit', 'failed'])('of the text takes the %s verdict and the count', (screen) => {
    const asked = stored('asker', { screen, failures: 3 });

    expect(edit(make(), asked, { content: 'What about port 4321?' })).toBe(true);
    expect(verdictOf(asked)).toEqual([null, 0]);
  });

  it.each(['clean', 'explicit', 'failed'])('that changes nothing keeps the %s verdict and the count', (screen) => {
    const asked = stored('asker', { screen, failures: 3, images: [ONE], transcription: READ_ONE });
    edit(make(), asked, { images: [ONE] });

    expect(verdictOf(asked)).toEqual([screen, 3]);
  });

  it.each([
    ['clean', [null, 0]],
    ['failed', [null, 0]],
    ['explicit', ['explicit', 3]]
  ])('that removes one of two images, of a %s post', (screen, left) => {
    const asked = stored('asker', { screen, failures: 3, images: [ONE, TWO], transcription: READ_BOTH });
    edit(make(), asked, { images: [TWO] });

    expect(DiscordHelpLog.get(asked.messageId).transcription.images).toEqual(['port 4321']);
    expect(verdictOf(asked)).toEqual(left);
  });

  it.each([
    ['read', READ_ONE],
    ['unread', null]
  ])('that removes the last image, %s, takes an explicit verdict', (name, transcription) => {
    const asked = stored('asker', { screen: 'explicit', failures: 3, images: [ONE], transcription });
    edit(make(), asked);

    expect(verdictOf(asked)).toEqual([null, 0]);
  });
});

describe('a new Transcription', () => {
  it.each([
    ['clean', [null, 0]],
    ['failed', [null, 0]],
    ['explicit', ['explicit', 3]]
  ])('of a %s post', (screen, left) => {
    const asked = stored('asker', { screen, failures: 3, images: [ONE] });
    make().onTranscription(asked.messageId, READ_ONE);

    expect(DiscordHelpLog.get(asked.messageId).transcription).toEqual(READ_ONE);
    expect(verdictOf(asked)).toEqual(left);
  });
});

describe('a second Transcription', () => {
  it('changes nothing', () => {
    const asked = stored('asker', { screen: 'clean', failures: 1, images: [ONE], transcription: READ_ONE });
    make().onTranscription(asked.messageId, READ_BOTH);

    expect([DiscordHelpLog.get(asked.messageId).transcription, verdictOf(asked)]).toEqual([READ_ONE, ['clean', 1]]);
  });
});

describe('an explicit image', () => {
  it.each([
    ['asker', true],
    ['member', true],
    ['user', false]
  ])('of the %s', (role, isMarked) => {
    const asked = stored(role, { images: [ONE] });
    const screening = make();

    expect(screening.onExplicitImage(asked.messageId)).toBe(true);
    expect(screening.isExplicit(asked.messageId)).toBe(isMarked);
    expect(screening.visible([asked], { withUnchecked: true })).toHaveLength(isMarked ? 0 : 1);
  });

  it('counts for nothing when an edit removed it, or the post is gone', () => {
    const asked = stored('asker', { images: [ONE] });
    const screening = make();
    edit(screening, asked);

    expect([screening.onExplicitImage(asked.messageId), screening.onExplicitImage('999')]).toEqual([false, false]);
    expect(verdictOf(asked)).toEqual([null, 0]);
    expect(screening.isExplicit('999')).toBe(false);
  });
});

describe('what changes during a check', () => {
  /** Screen one player's post while `during` runs inside its check, which then gives `result`. */
  const screenDuring = async (during, { result = CLEAN, ...options } = {}) => {
    const asked = stored('asker', options);
    const screening = make({ check: async () => {
      await during(screening, asked);
      return result;
    } });

    return { asked, screening, ...(await screening.screen([asked])) };
  };

  it('an explicit mark from an image stays after a clean check', async () => {
    const { asked, posts, state } = await screenDuring((screening, { messageId }) => screening.onExplicitImage(messageId), { images: [ONE] });

    expect([posts, state, verdictOf(asked)]).toEqual([[], 'done', ['explicit', 0]]);
  });

  it.each([
    ['clean', CLEAN],
    ['explicit', EXPLICIT],
    ['unusable', UNUSABLE]
  ])('new text gets nothing from a check of the old one: %s', async (name, result) => {
    const { asked, posts, state } = await screenDuring((screening, edited) => edit(screening, edited, { content: 'Something else' }), { result });

    expect([posts, state, verdictOf(asked)]).toEqual([[], 'open', [null, 0]]);
  });

  it('a new reading gets nothing from a check without it', async () => {
    const { asked, posts, state } = await screenDuring((screening, { messageId }) => screening.onTranscription(messageId, READ_ONE), { images: [ONE] });

    expect([posts, state, verdictOf(asked)]).toEqual([[], 'open', [null, 0]]);
  });

  it('a deleted post is gone', async () => {
    const remove = (screening, { messageId }) => db.prepare('DELETE FROM discord_help_log WHERE message_id = ?').run(messageId);
    const { asked, posts, state } = await screenDuring(remove);

    expect([posts, state, DiscordHelpLog.get(asked.messageId)]).toEqual([[], 'done', undefined]);
  });

  it.each([
    ['clean, then unusable', CLEAN, UNUSABLE, ['clean', 1]],
    ['unusable, then clean', UNUSABLE, CLEAN, ['clean', 1]],
    ['explicit, then clean', EXPLICIT, CLEAN, ['explicit', 0]],
    ['clean, then explicit', CLEAN, EXPLICIT, ['explicit', 0]],
    ['explicit, then unusable', EXPLICIT, UNUSABLE, ['explicit', 1]]
  ])('two checks at once: %s', async (name, first, second, left) => {
    const { asked } = await screenDuring((screening, { messageId }) => (
      screening.onChecked(messageId, DiscordHelpLog.get(messageId), first)
    ), { result: second });

    expect(verdictOf(asked)).toEqual(left);
  });
});

describe('the checks for one answer', () => {
  it('run at the same time, and keep the order of the posts', async () => {
    const waiting = [];
    const screening = make({ check: () => new Promise((resolve) => { waiting.push(resolve); }) });
    const asked = ['one', 'two', 'three'].map((content) => stored('member', { content }));
    const screened = screening.screen(asked);
    await Promise.resolve();
    expect(waiting).toHaveLength(3);
    waiting.reverse().forEach((resolve) => resolve(CLEAN));

    expect(contents((await screened).posts)).toEqual(['one', 'two', 'three']);
  });

  it('give what is readable when others stay open', async () => {
    const asked = ['one', 'BROKEN', 'three'].map((content) => stored('member', { content }));
    const { posts, state } = await make({ check: ({ content }) => (content === 'BROKEN' ? UNUSABLE : CLEAN) }).screen(asked);

    expect([contents(posts), state]).toEqual([['one', 'three'], 'open']);
  });
});

describe('a run that checks no failed post again', () => {
  it.each([[false], [true]])('checks only a post with no verdict, in turn: %s', async (inTurn) => {
    const [failed, unread] = [stored('member', { screen: 'failed', failures: 1 }), stored('member')];
    const screening = make();
    const { posts, state } = await screening.screen([failed, unread], { inTurn, retryFailed: false });

    expect(screening.checked).toEqual([[unread.messageId, 'member']]);
    expect([posts.map(({ messageId }) => messageId), state]).toEqual([[unread.messageId], 'open']);
  });
});

describe('the checks for one summary', () => {
  it('run one after the other, each on the post as it is at its turn', async () => {
    const [first, changed, removed] = [stored('member'), stored('member', { content: 'Before' }), stored('member')];
    const read = [];
    let running = 0;
    const screening = make({
      check: async (row) => {
        running += 1;
        read.push([row.messageId, row.content, running]);
        if (row.messageId === first.messageId) {
          edit(screening, changed, { content: 'After' });
          db.prepare('DELETE FROM discord_help_log WHERE message_id = ?').run(removed.messageId);
        }
        await new Promise((resolve) => { setImmediate(resolve); });
        running -= 1;
        return CLEAN;
      }
    });
    const { posts, state } = await screening.screen([first, changed, removed], { inTurn: true });

    expect(read).toEqual([[first.messageId, expect.any(String), 1], [changed.messageId, 'After', 1]]);
    expect([posts.map(({ messageId }) => messageId), state]).toEqual([[first.messageId, changed.messageId], 'done']);
  });

  it.each([
    ['the probe', () => { let left = 1; return { mayCall: () => (left -= 1) >= 0 }; }, 1],
    ['the meter during the call', () => { let left = 1; return { check: () => ((left -= 1) >= 0 ? CLEAN : REFUSED) }; }, 2]
  ])('stop at the first one that %s refuses', async (_, options, checks) => {
    const posts = [stored('member'), stored('member'), stored('member')];
    const screening = make(options());
    const { state } = await screening.screen(posts, { inTurn: true });

    expect([state, screening.checked.length]).toEqual(['refused', checks]);
    expect(posts.map(verdictOf)).toEqual([['clean', 0], [null, 0], [null, 0]]);
  });

  it('go on after one that fails', async () => {
    const posts = [stored('member'), stored('member')];
    const screening = make({ check: (row) => (row.messageId === posts[0].messageId ? ERROR : CLEAN) });
    const { posts: shown, state } = await screening.screen(posts, { inTurn: true });

    expect([shown.map(({ messageId }) => messageId), state]).toEqual([[posts[1].messageId], 'open']);
  });
});
