import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const {
  editEvent, hasOwnMark, isLastingFetchError, messageEvent, pressEvent, reactionClearEvent, reactionEvent, threadEvent, threadOfPacket
} = require('../src/discordBot/events');
const { MAX_IMAGE_BYTES, MAX_IMAGE_SIDE } = require('../src/discordBot/images');

const file = (name, extra = {}) => ({
  id: `att-${name}`, url: `https://cdn.discordapp.com/attachments/1/2/${name}`, contentType: 'image/png', size: 200_000, width: 1280, height: 720, ...extra
});

/** A discord.js message as the mapping reads it, with attachments in posting order. */
const discordMessage = (attachments, extra = {}) => ({
  id: '900000000000000001',
  channelId: '123456789012345678',
  channel: { isThread: () => false },
  author: { id: '423456789012345678', bot: false },
  content: 'see pic',
  reference: null,
  createdTimestamp: Date.parse('2026-12-10T12:00:01.000Z'),
  attachments: new Map(attachments.map((attachment, at) => [String(at), attachment])),
  ...extra
});

const urlsOf = (event) => event.images.map(({ url }) => url.split('/').pop());

describe('the gateway message mapping', () => {
  it('names who wrote the message a reply is to, and nobody for a forward or one Discord did not send', () => {
    const replyToAuthor = (type, repliedUser) => messageEvent(discordMessage([], {
      reference: { type, messageId: '900000000000000000' }, mentions: { repliedUser }
    })).replyToAuthorId;

    expect([replyToAuthor(0, { id: '323456789012345678' }), replyToAuthor(0, null), replyToAuthor(1, { id: '323456789012345678' })])
      .toEqual(['323456789012345678', null, null]);
    expect(messageEvent(discordMessage([])).replyToAuthorId).toBeNull();
  });

  it('keeps each supported image type, with its attachment id, URL and content type', () => {
    const event = messageEvent(discordMessage([
      file('a.jpg', { contentType: 'image/jpeg' }),
      file('b.png'),
      file('c.gif', { contentType: 'image/gif' }),
      file('d.webp', { contentType: 'image/webp' })
    ]));

    expect(event.images).toEqual([
      { id: 'att-a.jpg', url: file('a.jpg').url, contentType: 'image/jpeg' },
      { id: 'att-b.png', url: file('b.png').url, contentType: 'image/png' },
      { id: 'att-c.gif', url: file('c.gif').url, contentType: 'image/gif' },
      { id: 'att-d.webp', url: file('d.webp').url, contentType: 'image/webp' }
    ]);
    expect(event.moreImages).toBe(0);
    expect(event).not.toHaveProperty('hasImage');
  });

  it.each([
    ['another image type', { contentType: 'image/heic' }],
    ['a file that is not an image', { contentType: 'text/plain' }],
    ['no content type', { contentType: null }],
    ['a file over the size limit', { size: MAX_IMAGE_BYTES + 1 }],
    ['an image too wide', { width: MAX_IMAGE_SIDE + 1 }],
    ['an image too tall', { height: MAX_IMAGE_SIDE + 1 }],
    ['an image with no dimensions', { width: null, height: null }]
  ])('drops %s, and does not count it', (_, extra) => {
    const event = messageEvent(discordMessage([file('skip', extra), file('kept.png')]));

    expect(urlsOf(event)).toEqual(['kept.png']);
    expect(event.moreImages).toBe(0);
  });

  it('keeps an image at the limits', () => {
    const event = messageEvent(discordMessage([file('edge.png', { size: MAX_IMAGE_BYTES, width: MAX_IMAGE_SIDE, height: MAX_IMAGE_SIDE })]));
    expect(urlsOf(event)).toEqual(['edge.png']);
  });

  it('keeps the first 4 supported images in attachment order, and counts the supported ones beyond them', () => {
    const event = messageEvent(discordMessage([
      file('1.png'), file('log.txt', { contentType: 'text/plain' }), file('2.png'), file('3.png'),
      file('4.png'), file('5.png'), file('huge.png', { size: MAX_IMAGE_BYTES + 1 }), file('6.png')
    ]));

    expect(urlsOf(event)).toEqual(['1.png', '2.png', '3.png', '4.png']);
    expect(event.moreImages).toBe(2);
  });

  it('names the message a reply answers, but not one a forward carries', () => {
    const reply = messageEvent(discordMessage([], { reference: { type: 0, messageId: '900000000000000000' } }));
    const forward = messageEvent(discordMessage([], { reference: { type: 1, messageId: '900000000000000000' } }));

    expect([reply.replyTo, forward.replyTo]).toEqual(['900000000000000000', null]);
  });

  it('carries no images for a message without attachments', () => {
    expect(messageEvent(discordMessage([]))).toMatchObject({ images: [], moreImages: 0 });
  });

  it('gives an edit the same image list, and when someone edited it last', () => {
    const files = ['1.png', '2.png', '3.png', '4.png', '5.png'].map((name) => file(name));
    const message = discordMessage(files, { content: 'new text', editedTimestamp: 1_765_000_000_000 });

    expect(editEvent(message)).toEqual({
      type: 'edit', id: message.id, content: 'new text', images: messageEvent(message).images, moreImages: 1, editedAt: 1_765_000_000_000
    });
    expect(editEvent(discordMessage([])).editedAt).toBeNull();
  });
});

describe('the button mapping', () => {
  it('carries the message the button sits on, who pressed it, and the action in its id', () => {
    const interaction = { customId: 'down', message: discordMessage([]), user: { id: '433456789012345678' } };

    expect(pressEvent(interaction)).toEqual({ type: 'press', messageId: '900000000000000001', userId: '433456789012345678', action: 'down' });
  });
});

describe('the reaction mapping', () => {
  const THREAD = '900000000000000005';
  /** An uncached message, as discord.js gives it with a reaction: ids and the channel, with no author or text. */
  const partial = (channelId, channel) => ({ id: '900000000000000001', channelId, channel, author: null, content: null });
  const inThread = partial(THREAD, { isThread: () => true, parentId: '123456789012345678' });
  const inChannel = partial('123456789012345678', { isThread: () => false, parentId: '555' });

  it('carries where the message is, who reacted, the emoji, and whether it was added', () => {
    const user = { id: '223456789012345678' };

    expect(reactionEvent({ emoji: { name: '✅' }, message: inThread }, user, true)).toEqual({
      type: 'reaction', channelId: THREAD, parentId: '123456789012345678', messageId: '900000000000000001', userId: user.id, emoji: '✅', added: true
    });
    expect(reactionEvent({ emoji: { name: '✅' }, message: inChannel }, user, false)).toMatchObject({ parentId: null, added: false });
  });

  it('names the emoji a clear took, or none for all of them', () => {
    expect(reactionClearEvent(inChannel, { name: '✅' })).toEqual({
      type: 'reactionClear', channelId: '123456789012345678', messageId: '900000000000000001', emoji: '✅'
    });
    expect(reactionClearEvent(inChannel).emoji).toBeNull();
  });

  it("finds the bot's own ✅ among a message's reactions, and no one else's", () => {
    const hourglass = { emoji: { id: null, name: '⏳' }, me: true };
    const check = (me) => ({ emoji: { id: null, name: '✅' }, me });

    expect(hasOwnMark([hourglass, check(true)])).toBe(true);
    expect(hasOwnMark(new Map([['✅', check(true)]]).values())).toBe(true);
    expect(hasOwnMark([hourglass, check(false)])).toBe(false);
    // Discord leaves the field out of a message without reactions.
    expect(hasOwnMark(undefined)).toBe(false);
  });
});

describe('the thread mapping', () => {
  const HELP = '123456789012345678';
  const CREATOR = '423456789012345678';
  /** A THREAD_CREATE or THREAD_UPDATE payload, as Discord's gateway sends it. */
  const packet = (extra = {}) => ({
    id: '900000000000000001', type: 11, guild_id: '1', parent_id: HELP, owner_id: CREATOR, name: 'Setup',
    thread_metadata: { archived: false, auto_archive_duration: 4320, locked: false }, ...extra
  });

  it('carries the thread\'s channel, creator, name and archive state from a gateway payload', () => {
    expect(threadEvent(threadOfPacket(packet()), null)).toEqual({
      type: 'thread', id: '900000000000000001', parentId: HELP, creatorId: CREATOR, starter: null, name: 'Setup', archived: false
    });
    expect(threadEvent(threadOfPacket(packet({ thread_metadata: { archived: true } })), null).archived).toBe(true);
  });

  it('carries who wrote the message it was started on, and whether that is a bot', () => {
    const thread = { id: '900000000000000001', parentId: HELP, ownerId: CREATOR, name: 'Setup', archived: null };
    const bot = discordMessage([], { author: { id: '323456789012345678', bot: true } });

    expect(threadEvent(thread, discordMessage([])).starter).toEqual({ authorId: '423456789012345678', isBot: false });
    expect(threadEvent(thread, bot)).toMatchObject({ starter: { authorId: '323456789012345678', isBot: true }, archived: false });
  });
});

describe('a failed Discord fetch', () => {
  it.each([
    ['Missing Access', { status: 403, code: 50001 }],
    ['Unknown Message', { status: 404, code: 10008 }],
    ['Unknown Channel', { status: 404, code: 10003 }]
  ])('counts %s as lasting', (_, error) => {
    expect(isLastingFetchError(Object.assign(new Error('fetch failed'), error))).toBe(true);
  });

  it.each([
    ['a rate limit', { status: 429 }],
    ['a server error', { status: 503 }],
    ['a network error', { code: 'ECONNRESET' }],
    ['a bad token', { status: 401, code: 0 }],
    ['Missing Permissions', { status: 403, code: 50013 }]
  ])('counts %s as one that may pass', (_, error) => {
    expect(isLastingFetchError(Object.assign(new Error('fetch failed'), error))).toBe(false);
  });
});
