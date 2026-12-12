/** Discord's cap on one message. */
const DISCORD_MESSAGE_LIMIT = 2000;

/** An answer never takes more messages than this. */
const MAX_REPLY_PARTS = 3;

const MIN_WORDS = 2;
const MIN_CHARACTERS = 8;

/** What stands where `/forget-me` took a mention of its player out of a stored text. */
const ERASED_MENTION = '@player';

const CUSTOM_EMOJI = /<a?:\w+:\d+>/g;
const MENTION = /<(?:@[!&]?|#)\d+>/g;
// Emoji, their joiners and modifiers, punctuation, symbols and space: nothing a question is made of.
const NOT_WORDS = /[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}⃣\p{P}\p{S}\p{Z}\s‍️]/gu;

/**
 * Whether a message is too short to be a question: under two words, under eight characters, or only
 * emoji, mentions and punctuation.
 *
 * @param {string} content - The message text
 * @returns {boolean}
 */
const isTooShort = (content) => {
  const text = String(content ?? '').replace(CUSTOM_EMOJI, ' ').replace(MENTION, ' ');
  if (text.replace(NOT_WORDS, '').length === 0) return true;
  const words = text.trim().split(/\s+/).filter(Boolean);

  return words.length < MIN_WORDS || [...words.join('')].length < MIN_CHARACTERS;
};

/** Cut text to at most `limit` characters, at a space when one is near the end, and never inside an emoji. */
const cutAt = (text, limit) => {
  if (text.length <= limit) return text;
  const space = text.lastIndexOf(' ', limit);

  return text.slice(0, space > limit / 2 ? space : limit).replace(/[\uD800-\uDBFF]$/, '').trimEnd();
};

/** Text of at most `limit` characters, with an ellipsis when it was longer. */
const shorten = (text, limit) => (text.length <= limit ? text : `${cutAt(text, limit - 1)}…`);

/** A paragraph longer than the limit, as pieces that fit: by line, then by word. */
const pieces = (paragraph, limit) => {
  if (paragraph.length <= limit) return [paragraph];
  const lines = paragraph.split('\n');
  if (lines.length > 1) return lines.flatMap((line) => pieces(line, limit));
  const out = [];
  let rest = paragraph;
  while (rest.length > limit) {
    const head = cutAt(rest, limit);
    out.push(head);
    rest = rest.slice(head.length).trimStart();
  }
  if (rest) out.push(rest);

  return out;
};

/**
 * Split an answer into Discord messages at paragraph breaks.
 *
 * A longer answer is cut to three messages. The tail, such as a mention, ends the last message and always fits.
 *
 * @param {string} text - The answer
 * @param {Object} [options]
 * @param {string} [options.tail] - Text that must end the last message
 * @returns {string[]}
 */
const splitReply = (text, { tail = '' } = {}) => {
  const limit = DISCORD_MESSAGE_LIMIT;
  const paragraphs = String(text).trim().split(/\n\s*\n/).map((part) => part.trim()).filter(Boolean)
    .flatMap((paragraph) => pieces(paragraph, limit));
  const parts = [];
  for (const paragraph of paragraphs) {
    const last = parts.length - 1;
    if (last >= 0 && parts[last].length + 2 + paragraph.length <= limit) parts[last] += `\n\n${paragraph}`;
    else parts.push(paragraph);
  }
  const kept = parts.slice(0, MAX_REPLY_PARTS);
  if (!tail) return kept;
  if (kept.length === 0) return [tail];
  const room = limit - tail.length - 2;
  const last = kept.length - 1;
  if (kept[last].length > room) kept[last] = `${cutAt(kept[last], room - 1)}…`;
  kept[last] += `\n\n${tail}`;

  return kept;
};

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Remove the wiki links a model wrote, so the answer's one link is the one the bot adds. A markdown link
 * keeps its text.
 *
 * @param {string} text - The answer
 * @param {string|null} base - The wiki's address up to and with `/wiki/`
 * @returns {string}
 */
const stripWikiLinks = (text, base) => {
  if (!base) return text;
  const url = `${escapeRegExp(base)}[^\\s)>]*`;

  return text
    .replace(new RegExp(`\\[([^\\]]*)\\]\\(<?${url}>?\\)`, 'gi'), '$1')
    .replace(new RegExp(`<?${url}>?`, 'gi'), '')
    .replace(/[ \t]+$/gm, '');
};

/** The longest thread name the bot gives. */
const THREAD_NAME_LIMIT = 60;

/** The thread name when the check gave no usable title. */
const FIXED_THREAD_NAME = 'Help from Morphie';

const LINK = /\w+:\/\/|\bwww\.|\bdiscord\.gg\b/i;
const NAMES_SOMEONE = /<(?:[@#]|a?:\w+:)|(?:^|\s)@\S/;

/**
 * A thread's name from the check's title: one line, cut at a word. A title with no words, a mention or a link
 * gives the fixed name.
 *
 * @param {*} title
 * @returns {string}
 */
const threadName = (title) => {
  const line = typeof title === 'string' ? title.replace(/\s+/g, ' ').trim() : '';
  if (!/[\p{L}\p{N}]/u.test(line) || LINK.test(line) || NAMES_SOMEONE.test(line)) return FIXED_THREAD_NAME;

  return cutAt(line, THREAD_NAME_LIMIT);
};

/**
 * The line that links a guide section by its heading. Square brackets in a heading would end the link text
 * early, so they become round ones. Angle brackets keep Discord from showing an embed.
 *
 * @param {{ heading?: string, label?: string, wikiUrl: string }} section
 * @returns {string}
 */
const readMoreLine = ({ heading, label, wikiUrl }) => {
  const text = String(heading || label || 'the guide').replace(/\[/g, '(').replace(/\]/g, ')').replace(/[\\*_`~|]/g, '\\$&');

  return `📖 Read more: [${text}](<${wikiUrl}>)`;
};

/**
 * An edited text without the mentions `/forget-me` took out of the stored one: Discord still has them, and an edit brings
 * the whole text.
 *
 * @param {string} stored
 * @param {string} content
 * @returns {string}
 */
const keepErased = (stored, content) => (stored.includes(ERASED_MENTION)
  ? content.replace(/<@!?\d+>/g, (mention) => (stored.includes(mention) ? mention : ERASED_MENTION))
  : content);

module.exports = {
  DISCORD_MESSAGE_LIMIT, ERASED_MENTION, FIXED_THREAD_NAME, THREAD_NAME_LIMIT, isTooShort, keepErased, readMoreLine, shorten, splitReply, stripWikiLinks, threadName
};
