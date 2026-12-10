/**
 * The query embedder: MiniLM through transformers.js, loaded once at start. Only the player's question is
 * embedded; the guide's vectors come with the help pack.
 */

const path = require('path');

/** The model of the help pack's vectors, and the weights the app builds them with. */
const QUERY_MODEL = 'Xenova/all-MiniLM-L6-v2';
const QUERY_DTYPE = 'q8';

/**
 * The transformers.js loader: a function that embeds one text as a normalized Float32Array.
 *
 * @param {string} cacheDir - Where the model files are kept, so a redeploy does not download them again
 * @returns {Promise<Function>}
 */
const loadTransformers = async (cacheDir) => {
  const { pipeline, env } = await import('@huggingface/transformers');
  env.cacheDir = cacheDir;
  const extractor = await pipeline('feature-extraction', QUERY_MODEL, { dtype: QUERY_DTYPE });

  return async (text) => {
    const output = await extractor([text], { pooling: 'mean', normalize: true });
    const vector = Float32Array.from(output.data);
    output.dispose?.();

    return vector;
  };
};

/**
 * @param {Object} [options]
 * @param {Function} [options.load] - Returns a promise of the embed function; called once
 * @param {string} [options.dir] - The bot's directory, for the default loader's model cache
 * @param {Function} [options.log]
 * @returns {{ model: string, load: Function, embed: Function }}
 */
const createQueryEmbedder = ({ load, dir, log = console.error } = {}) => {
  const loader = load ?? (() => loadTransformers(path.join(dir, 'models')));
  let loading = null;

  const start = () => {
    loading ||= Promise.resolve().then(loader).catch((error) => {
      log(`Discord bot: the query model did not load (${error.message}).`);
      return null;
    });
    return loading;
  };

  return {
    model: QUERY_MODEL,
    /** Load the model. Later calls return the same load. Resolves to whether it loaded. */
    load: async () => (await start()) !== null,
    /** The query's normalized vector, or null when the model did not load or the embed failed. */
    embed: async (text) => {
      const embed = await start();
      if (!embed) return null;
      try {
        return await embed(text);
      } catch (error) {
        log(`Discord bot: a query embed failed (${error.message}).`);
        return null;
      }
    }
  };
};

module.exports = { QUERY_MODEL, createQueryEmbedder };
