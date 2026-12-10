/**
 * The model adapter on the Anthropic SDK: one structured call in, the parsed output and its usage out.
 *
 * The system prompt is cached. A response that does not parse still returns its usage, because it was billed.
 */

const count = (value) => (Number.isInteger(value) && value > 0 ? value : 0);

/** The SDK's usage as the four token counts a cost is made of. */
const tokensOf = (usage = {}) => ({
  input: count(usage.input_tokens),
  output: count(usage.output_tokens),
  cacheWrite: count(usage.cache_creation_input_tokens),
  cacheRead: count(usage.cache_read_input_tokens)
});

const parse = (content) => {
  const text = (content ?? []).filter((block) => block.type === 'text').map((block) => block.text).join('');
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/**
 * @param {Object} options
 * @param {Object} [options.client] - An Anthropic client; built from `apiKey` when absent
 * @param {string} [options.apiKey]
 * @returns {{ complete: Function }}
 */
const createAnthropicModel = ({ client, apiKey } = {}) => {
  let api = client;
  const sdk = () => {
    if (!api) {
      const Anthropic = require('@anthropic-ai/sdk');
      api = new Anthropic({ apiKey });
    }
    return api;
  };

  return {
    /**
     * @param {Object} call
     * @param {string} call.model - The model id
     * @param {string} call.system - The system prompt
     * @param {Object[]} call.messages - `{ role, content }` turns
     * @param {Object} call.schema - The JSON schema of the output
     * @param {number} call.maxTokens
     * @returns {Promise<{ output: Object|null, usage: Object, stopReason: string|null }>}
     */
    complete: async ({ model, system, messages, schema, maxTokens }) => {
      const response = await sdk().messages.create({
        model,
        max_tokens: maxTokens,
        system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
        messages,
        output_config: { format: { type: 'json_schema', schema } }
      });

      return {
        output: response.stop_reason === 'end_turn' ? parse(response.content) : null,
        usage: tokensOf(response.usage),
        stopReason: response.stop_reason ?? null
      };
    }
  };
};

module.exports = { createAnthropicModel };
