import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const { editEvent, isLastingFetchError, messageEvent } = require('../src/discordBot/events');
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

  it('gives an edit the same image list', () => {
    const message = discordMessage([file('1.png'), file('2.png'), file('3.png'), file('4.png'), file('5.png')], { content: 'new text' });

    expect(editEvent(message)).toEqual({
      type: 'edit', id: message.id, content: 'new text', images: messageEvent(message).images, moreImages: 1
    });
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
