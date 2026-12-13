const { MINILM } = require('./queryEmbedder');

/**
 * Keeps the query embedder on the model that the loaded help pack names, while the bot answers.
 *
 * The model that serves embeds questions and past answers. It changes in one step, once the next model has loaded and
 * has vectors of every past answer. Until then the guide, whose vectors are already the next model's, is searched by
 * keywords. With no model serving, the first that loads serves at once.
 *
 * @param {Object} deps
 * @param {ReturnType<import('./queryEmbedder').createQueryEmbedder>} deps.embedder
 * @param {ReturnType<import('./pastAnswers').createPastAnswers>} deps.past
 * @param {Function} deps.log
 * @returns {{ open: Function, follow: Function }}
 */
const createModelChange = ({ embedder, past, log }) => {
  let wanted = null;
  let running = null;
  /** The unknown name the log already has. */
  let loggedUnknown = null;

  /**
   * Serve a first model: the one the stored past answers have, so they are found at once, else the pack's.
   * Resolves to the model it tried, or null when one serves already.
   */
  const serveFirst = async (target) => {
    if (embedder.current()) return null;
    const first = past.storedModel() ?? (embedder.knows(target) ? target : MINILM);
    const loaded = await embedder.load(first);
    if (loaded && !embedder.current()) embedder.serve(loaded);

    return first;
  };

  const step = async (target) => {
    const tried = await serveFirst(target);
    const isWanted = () => wanted === target;
    const isKnown = embedder.knows(target);
    if (!isKnown && loggedUnknown !== target) log(`Discord bot: the help pack's model ${target} is unknown, so the guide is searched by keywords.`);
    loggedUnknown = isKnown ? null : target;

    const serving = embedder.current();
    if (!serving && tried === target) return;
    const next = isKnown && serving?.name !== target ? await embedder.load(target) : null;
    if (next && !embedder.current()) embedder.serve(next);
    const model = next ?? serving;
    if (!model || !isWanted()) return;
    const embedded = await past.changeTo(model, isWanted);
    if (embedded > 0) log(`Past answers: ${embedded} embedded with ${model.name}.`);
  };

  const run = async () => {
    for (let done = null; wanted !== done;) {
      done = wanted;
      await step(done);
    }
  };

  return {
    /**
     * Serve a first model at start, without waiting for a change to the pack's.
     *
     * @param {string|null} model - The stored pack's model, or null with no pack, which loads nothing
     */
    open: async (model) => {
      if (model !== null) await serveFirst(model);
    },

    /**
     * Change to the pack's model, and embed what its vectors miss. Call it after each sync: a failed load is tried
     * again then. A call during a change joins it, and a new model replaces the one it changes to.
     *
     * @param {string|null} model - The loaded pack's model, or null with no pack
     * @returns {Promise<void>}
     */
    follow: (model) => {
      wanted = model;
      running ||= run().finally(() => { running = null; });

      return running;
    }
  };
};

module.exports = { createModelChange };
