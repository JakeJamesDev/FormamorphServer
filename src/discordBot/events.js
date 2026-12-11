const { imagesOf } = require('./images');

/**
 * Discord messages as the core's events. Kept apart from the gateway, so it loads without discord.js.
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
  ...imagesOfMessage(message),
  createdAt: message.createdTimestamp,
  missed
});

/** An updated message as the core's `edit` event. */
const editEvent = (message) => ({ type: 'edit', id: message.id, content: message.content, ...imagesOfMessage(message) });

module.exports = { editEvent, imagesOfMessage, messageEvent };
