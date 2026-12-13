import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const { MINILM, MODELS, createQueryEmbedder, loadedModel } = require('../src/discordBot/queryEmbedder');

/**
 * The real query embedder with one model, which serves at once.
 *
 * @param {Object} options
 * @param {string} options.model
 * @param {Function} options.embed - Takes a text and gives its vector
 * @param {Object} [options.traits] - The model's prefix and minimums; MiniLM's by default
 */
export const servingEmbedder = ({ model, embed, traits = MODELS[MINILM] }) => {
  const log = () => {};
  const embedder = createQueryEmbedder({ models: { [model]: { ...traits, load: async () => embed } }, log });
  embedder.serve(loadedModel(model, traits, embed, log));

  return embedder;
};
