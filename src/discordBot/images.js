const { IMAGE_READ_SCHEMA, IMAGE_READ_SYSTEM, imageReadContent } = require('./persona');

/**
 * The image read (Q1–Q7): Haiku writes down what a message's images show, and the bot keeps only that text.
 */

/** The content types the read takes (Q1). */
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);
/** The most images read from one message (Q4). */
const MAX_IMAGES = 4;
/** The largest image the API takes: 10 MB once base64-encoded. */
const MAX_IMAGE_BYTES = Math.floor((10 * 1024 * 1024 * 3) / 4);
/** The longest side the API takes, in pixels. */
const MAX_IMAGE_SIDE = 8000;
/** The longest transcription kept for one image. */
const MAX_TRANSCRIPTION_CHARS = 1500;
/** Fits 4 capped transcriptions and the JSON around them. */
const IMAGE_READ_MAX_TOKENS = 3000;

/**
 * The images of a message the read takes: supported, within the API's limits, in attachment order.
 *
 * @param {{ id: string, contentType?: string|null, size?: number, width?: number|null, height?: number|null, url: string }[]} attachments
 * @returns {{ images: { id: string, url: string, contentType: string }[], moreImages: number }} The first 4, and how many more
 */
const imagesOf = (attachments) => {
  const fits = attachments
    .map((file) => ({ ...file, contentType: String(file.contentType ?? '').split(';')[0].trim().toLowerCase() }))
    .filter(({ contentType, size, width, height }) => IMAGE_TYPES.has(contentType) && size <= MAX_IMAGE_BYTES
      && width > 0 && height > 0 && width <= MAX_IMAGE_SIDE && height <= MAX_IMAGE_SIDE)
    .map(({ id, url, contentType }) => ({ id, url, contentType }));

  return { images: fits.slice(0, MAX_IMAGES), moreImages: Math.max(0, fits.length - MAX_IMAGES) };
};

/**
 * Whether a transcription holds a reading; an edit that removed the images leaves an empty one.
 *
 * @param {{ images: string[] }|null|undefined} transcription
 * @returns {boolean}
 */
const hasReadings = (transcription) => transcription?.images?.length > 0;

/** Whether two transcriptions hold the same readings. */
const hasSameReadings = (one, other) => JSON.stringify(one?.images ?? []) === JSON.stringify(other?.images ?? []);

/**
 * What an edit leaves of a stored transcription: the readings of the images still attached. An edit cannot add
 * images, so one with none leaves an empty read that no later read overwrites. The images still attached
 * without a reading count as not read. Readings stored without ids are cleared in full when any image goes.
 *
 * @param {{ images: string[], notRead: number, ids?: string[] }|null} stored
 * @param {{ ids: string[], total: number }} attached - The ids of the edited message's first 4 images, and how many it has
 * @returns {{ images: string[], notRead: number, ids?: string[] }|null}
 */
const keptReadings = (stored, { ids, total }) => {
  if (ids.length === 0) return { images: [], notRead: 0 };
  if (!hasReadings(stored)) return stored;
  if (!Array.isArray(stored.ids)) return total < stored.images.length + stored.notRead ? { images: [], notRead: 0 } : stored;
  const still = new Set(ids);
  const kept = stored.ids.flatMap((id, at) => (still.has(id) ? [at] : []));
  const notRead = Math.max(0, total - kept.length);
  if (kept.length === stored.ids.length && notRead === stored.notRead) return stored;

  return { images: kept.map((at) => stored.images[at]), notRead, ids: kept.map((at) => stored.ids[at]) };
};

/**
 * Whether a logged message holds nothing to read: no text and no transcription.
 *
 * @param {{ content: string|null, transcription?: { images: string[] }|null }} row
 * @returns {boolean}
 */
const isEmptyRow = ({ content, transcription }) => !String(content ?? '').trim() && !hasReadings(transcription);

/**
 * The transcription the models see for a logged message: the stored one, or a count of its images no read stored.
 *
 * @param {{ transcription: { images: string[], notRead: number }|null, imageCount?: number|null }} row
 * @returns {{ images: string[], notRead: number }|null}
 */
const shownTranscription = ({ transcription, imageCount }) => transcription ?? (imageCount > 0 ? { images: [], notRead: imageCount } : null);

/**
 * A message's typed text with its transcription, as plain text for search and embedding.
 *
 * @param {string} content
 * @param {{ images: string[] }|null} transcription
 * @returns {string}
 */
const withTranscription = (content, transcription) => [content, ...(transcription?.images ?? [])].filter(Boolean).join('\n');

/**
 * Read a message's images as a metered call, thinking off. A model refusal counts as explicit; a `max_tokens`
 * stop, an error, or output that does not match the images is a failed read; a gate refusal is `refused`.
 *
 * @param {Object} options
 * @param {{ call: Function }} options.meter
 * @param {{ id: string, authorId: string }} options.message - The message the images belong to
 * @param {{ id?: string, url: string }[]} options.images - At most 4
 * @param {number} options.moreImages - Supported images beyond them
 * @param {Function} [options.log]
 * @returns {Promise<{ status: 'read', transcription: { images: string[], notRead: number, ids?: string[] } }|{ status: 'explicit' }|{ status: 'failed' }|{ status: 'refused' }>}
 */
const readImages = async ({ meter, message, images, moreImages, log = () => {} }) => {
  const called = await meter.call({
    role: 'imageRead',
    subject: { message },
    system: IMAGE_READ_SYSTEM,
    messages: [{ role: 'user', content: imageReadContent(images) }],
    schema: IMAGE_READ_SCHEMA,
    maxTokens: IMAGE_READ_MAX_TOKENS,
    thinking: { type: 'disabled' }
  });
  if (called.status !== 'done') return { status: called.status };
  const { result } = called;
  if (result.stopReason === 'refusal') return { status: 'explicit' };
  const output = result.output;
  const read = Array.isArray(output?.images) ? output.images : null;
  if (!read || typeof output.explicit !== 'boolean' || read.length !== images.length || read.some((text) => typeof text !== 'string')) {
    log(`Discord bot: the image read returned no transcription (${result.stopReason ?? 'no stop reason'}).`);
    return { status: 'failed' };
  }
  if (output.explicit) return { status: 'explicit' };

  return {
    status: 'read',
    transcription: {
      images: read.map((text) => text.trim().slice(0, MAX_TRANSCRIPTION_CHARS)),
      notRead: moreImages,
      // Each reading keeps its attachment id, so an edit can drop only the images it removed.
      ...(images.every(({ id }) => id) ? { ids: images.map(({ id }) => id) } : {})
    }
  };
};

module.exports = { MAX_IMAGE_BYTES, MAX_IMAGE_SIDE, hasReadings, hasSameReadings, imagesOf, isEmptyRow, keptReadings, readImages, shownTranscription, withTranscription };
