const { imagesOf } = require('./images');

/**
 * Discord messages as the core's events, and how a failed fetch counts. Kept apart from the gateway, so it loads
 * without discord.js.
 */

/** Discord's reference type for a reply (`MessageReferenceType.Default`); a forward is another type. */
const REPLY_REFERENCE = 0;

const parentOf = (channel) => (channel?.isThread?.() ? channel.parentId : null);

/** A message's readable images, as the core's `images` and `moreImages`. */
const imagesOfMessage = (message) => imagesOf([...(message.attachments?.values() ?? [])]);

/** A created message as the core's `message` event. */
const messageEvent = (message, { missed = false } = {}) => ({
  type: 'message',
  id: message.id,
  channelId: message.channelId,
  parentId: parentOf(message.channel),
  authorId: message.author.id,
  authorIsBot: message.author.bot === true,
  content: message.content ?? '',
  replyTo: message.reference?.type === REPLY_REFERENCE ? message.reference.messageId ?? null : null,
  replyToAuthorId: message.reference?.type === REPLY_REFERENCE ? message.mentions?.repliedUser?.id ?? null : null,
  ...imagesOfMessage(message),
  createdAt: message.createdTimestamp,
  missed
});

/** An updated message as the core's `edit` event. */
const editEvent = (message) => ({ type: 'edit', id: message.id, content: message.content, ...imagesOfMessage(message) });

/** A button interaction as the core's `press` event. */
const pressEvent = (interaction) => ({
  type: 'press', messageId: interaction.message.id, userId: interaction.user.id, action: interaction.customId
});

/** A gateway thread payload with the fields of a discord.js thread. */
const threadOfPacket = (data) => ({
  id: data.id,
  parentId: data.parent_id ?? null,
  ownerId: data.owner_id ?? null,
  name: data.name ?? '',
  archived: data.thread_metadata?.archived === true
});

/**
 * A thread as the core's `thread` event.
 *
 * @param {{ id: string, parentId: string|null, ownerId: string|null, name: string, archived: boolean|null }} thread
 * @param {Object|null} starter - The discord.js message the thread was started on, or null for none
 * @returns {Object}
 */
const threadEvent = (thread, starter) => ({
  type: 'thread',
  id: thread.id,
  parentId: thread.parentId ?? null,
  creatorId: thread.ownerId ?? null,
  starter: starter ? { authorId: starter.author.id, isBot: starter.author.bot === true } : null,
  name: thread.name ?? '',
  archived: thread.archived === true
});

/** Discord's JSON error codes that never change for a message: Unknown Channel, Unknown Message, Missing Access. */
const LASTING_FETCH_CODES = new Set([10003, 10008, 50001]);

/**
 * Whether a failed Discord fetch fails for good. Any other error, such as a network error, a 5xx, a rate limit
 * or a bad token, may pass on a later try.
 *
 * @param {{ code?: number|string }} error
 * @returns {boolean}
 */
const isLastingFetchError = (error) => LASTING_FETCH_CODES.has(error?.code);

module.exports = { editEvent, imagesOfMessage, isLastingFetchError, messageEvent, pressEvent, threadEvent, threadOfPacket };
