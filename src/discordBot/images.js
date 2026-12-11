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
 * @param {{ contentType?: string|null, size?: number, width?: number|null, height?: number|null, url: string }[]} attachments
 * @returns {{ images: { url: string, contentType: string }[], moreImages: number }} The first 4, and how many more
 */
const imagesOf = (attachments) => {
  const fits = attachments
    .map((file) => ({ ...file, contentType: String(file.contentType ?? '').split(';')[0].trim().toLowerCase() }))
    .filter(({ contentType, size, width, height }) => IMAGE_TYPES.has(contentType) && size <= MAX_IMAGE_BYTES
      && width > 0 && height > 0 && width <= MAX_IMAGE_SIDE && height <= MAX_IMAGE_SIDE)
    .map(({ url, contentType }) => ({ url, contentType }));

  return { images: fits.slice(0, MAX_IMAGES), moreImages: Math.max(0, fits.length - MAX_IMAGES) };
};

/**
 * Whether a logged message holds nothing to read: no text and no transcription.
 *
 * @param {{ content: string|null, transcription?: { images: string[] }|null }} row
 * @returns {boolean}
 */
const isEmptyRow = ({ content, transcription }) => !String(content ?? '').trim() && !(transcription?.images?.length > 0);

/**
 * A message's typed text with its transcription, as plain text for search and embedding.
 *
 * @param {string} content
 * @param {{ images: string[] }|null} transcription
 * @returns {string}
 */
const withTranscription = (content, transcription) => [content, ...(transcription?.images ?? [])].filter(Boolean).join('\n');

/**
 * Read a message's images with the check model, thinking off. A refusal counts as explicit; a `max_tokens`
 * stop, an error, or output that does not match the images is a failed read.
 *
 * @param {Object} options
 * @param {{ complete: Function }} options.model
 * @param {string} options.modelId - The check model
 * @param {{ url: string }[]} options.images - At most 4
 * @param {number} options.moreImages - Supported images beyond them
 * @param {Function} options.record - `(result)` stores the call's usage
 * @param {Function} [options.log]
 * @returns {Promise<{ status: 'read', transcription: { images: string[], notRead: number } }|{ status: 'explicit' }|{ status: 'failed' }>}
 */
const readImages = async ({ model, modelId, images, moreImages, record, log = () => {} }) => {
  let result;
  try {
    result = await model.complete({
      model: modelId,
      system: IMAGE_READ_SYSTEM,
      messages: [{ role: 'user', content: imageReadContent(images) }],
      schema: IMAGE_READ_SCHEMA,
      maxTokens: IMAGE_READ_MAX_TOKENS,
      thinking: { type: 'disabled' }
    });
  } catch (error) {
    log(`Discord bot: the image read failed (${error.message}).`);
    return { status: 'failed' };
  }
  record(result);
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
    transcription: { images: read.map((text) => text.trim().slice(0, MAX_TRANSCRIPTION_CHARS)), notRead: moreImages }
  };
};

module.exports = { MAX_IMAGE_BYTES, MAX_IMAGE_SIDE, imagesOf, isEmptyRow, readImages, withTranscription };
