const fs = require('fs');
const path = require('path');

/**
 * The query embedder: the embedding models a help pack can name, through transformers.js. The guide's vectors come
 * with the pack, so the bot embeds only questions and past answers.
 *
 * @typedef {Object} QueryVector
 * @property {string} model - Only vectors of this model compare with it
 * @property {number} guideFloor - The least similarity a guide section needs
 * @property {number} pastFloor - The least similarity a past answer needs
 * @property {Float32Array} values - Normalized
 *
 * @typedef {Object} LoadedModel
 * @property {string} name
 * @property {Function} embedQuery - `(text)` → a promise of its QueryVector, or null when the embed failed
 * @property {Function} embedDocument - `(text)` → a promise of a normalized Float32Array, or null when the embed failed
 */

const MINILM = 'Xenova/all-MiniLM-L6-v2';

/** The app's pinned copy of LEAF. The app's `embeddingModelPin.json` holds the same id and revision. */
const LEAF = 'JakeJamesDev/mdbr-leaf-mt-ONNX-Formamorph';
const LEAF_REVISION = '0d5b589417843a19e0f95b08751f6d83e5f486f2';
const LEAF_GRAPH = 'onnx/model_quantized.onnx';
const GRAPH_TIMEOUT_MS = 60 * 1000;

/** The weights the app builds the pack's vectors with. */
const DTYPE = 'q8';

const transformers = async (cacheDir) => {
  const library = await import('@huggingface/transformers');
  library.env.cacheDir = cacheDir;

  return library;
};

const loadMiniLm = async (cacheDir) => {
  const { pipeline } = await transformers(cacheDir);
  const extractor = await pipeline('feature-extraction', MINILM, { dtype: DTYPE });

  return async (text) => {
    const output = await extractor([text], { pooling: 'mean', normalize: true });
    const vector = Float32Array.from(output.data);
    output.dispose?.();

    return vector;
  };
};

/**
 * Put LEAF's graph file in the transformers.js cache. The library fetches it beside the second weights file and
 * awaits it last, so a failed fetch of its own would be an unhandled rejection, which ends the process.
 */
const cacheLeafGraph = async (cacheDir) => {
  const file = path.join(cacheDir, LEAF, LEAF_REVISION, LEAF_GRAPH);
  if (fs.existsSync(file)) return;
  const response = await fetch(`https://huggingface.co/${LEAF}/resolve/${LEAF_REVISION}/${LEAF_GRAPH}`, { signal: AbortSignal.timeout(GRAPH_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`Hugging Face answered ${response.status} for ${LEAF_GRAPH}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.partial`, bytes);
  fs.renameSync(`${file}.partial`, file);
};

/** LEAF's vector is its own `sentence_embedding` output, not the token mean that the pipeline gives. */
const loadLeaf = async (cacheDir) => {
  await cacheLeafGraph(cacheDir);
  const { AutoModel, AutoTokenizer } = await transformers(cacheDir);
  const tokenizer = await AutoTokenizer.from_pretrained(LEAF, { revision: LEAF_REVISION });
  const model = await AutoModel.from_pretrained(LEAF, { revision: LEAF_REVISION, dtype: DTYPE });

  return async (text) => {
    const output = await model(tokenizer([text], { padding: true, truncation: true }));
    const { data } = output.sentence_embedding;
    const length = Math.hypot(...data);
    const vector = Float32Array.from(data, (value) => value / length);
    for (const tensor of Object.values(output)) tensor.dispose?.();

    return vector;
  };
};

/**
 * Each model by the name a pack gives it. `load` takes the cache directory and resolves to a function that embeds one
 * text as a normalized Float32Array.
 */
const MODELS = Object.freeze({
  [MINILM]: { load: loadMiniLm, queryPrefix: '', guideFloor: 0.37, pastFloor: 0.37 },
  [LEAF]: {
    load: loadLeaf,
    queryPrefix: 'Represent this sentence for searching relevant passages: ',
    guideFloor: 0.70,
    // Measured on few past answers, so it can move without the guide's.
    pastFloor: 0.70
  }
});

/**
 * @param {string} name
 * @param {{ queryPrefix: string, guideFloor: number, pastFloor: number }} traits - Its entry in `MODELS`
 * @param {Function} embed - What its `load` gave
 * @param {Function} log
 * @returns {LoadedModel}
 */
const loadedModel = (name, { queryPrefix, guideFloor, pastFloor }, embed, log) => {
  const tryEmbed = async (text) => {
    try {
      return await embed(text);
    } catch (error) {
      log(`Discord bot: an embed failed (${error.message}).`);
      return null;
    }
  };

  return {
    name,
    embedQuery: async (text) => {
      const values = await tryEmbed(queryPrefix + text);
      return values && { model: name, guideFloor, pastFloor, values };
    },
    embedDocument: tryEmbed
  };
};

/**
 * @param {Object} [options]
 * @param {Object} [options.models] - In the shape of `MODELS`
 * @param {string} [options.dir] - The bot's directory; its `models` folder keeps the files, so a redeploy does not download them again
 * @param {Function} [options.log]
 * @returns {{ knows: Function, load: Function, serve: Function, current: Function, query: Function }}
 */
const createQueryEmbedder = ({ models = MODELS, dir = '', log = console.error } = {}) => {
  const loading = new Map();
  let serving = null;

  const loadOnce = async (model) => {
    try {
      const loaded = loadedModel(model, models[model], await models[model].load(path.join(dir, 'models')), log);
      log(`Query model: ${model} loaded.`);

      return loaded;
    } catch (error) {
      log(`Discord bot: the query model ${model} did not load (${error.message}).`);
      return null;
    }
  };

  return {
    /** Whether the bot has this model. */
    knows: (model) => Object.hasOwn(models, model),

    /**
     * Load a model the bot knows. Calls during a load join it, and a call after a failed one tries again.
     *
     * @param {string} model
     * @returns {Promise<LoadedModel|null>}
     */
    load: (model) => {
      if (!loading.has(model)) loading.set(model, loadOnce(model).finally(() => loading.delete(model)));
      return loading.get(model);
    },

    /** Make a loaded model the one that embeds questions and past answers. */
    serve: (loaded) => { serving = loaded; },

    /** The model that serves now, or null. Take it once for vectors that belong together. */
    current: () => serving,

    /**
     * A question's vector, by the model that serves when it is done.
     *
     * @param {string} text
     * @returns {Promise<QueryVector|null>} Null with no model, or when the embed failed
     */
    query: async (text) => {
      for (;;) {
        const model = serving;
        if (!model) return null;
        const vector = await model.embedQuery(text);
        if (model === serving) return vector;
      }
    }
  };
};

module.exports = { MINILM, LEAF, MODELS, createQueryEmbedder, loadedModel };
