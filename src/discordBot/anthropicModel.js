/**
 * The model adapter on the Anthropic SDK: one structured answer in, the parsed output and its usage out.
 *
 * With tools, it runs the tool loop until the model answers or the round limit; the last round offers no tool
 * call. The system prompt is cached. A response that does not parse still returns its usage, because it was billed.
 */

const count = (value) => (Number.isInteger(value) && value > 0 ? value : 0);

const addTokens = (a, b) => ({
  input: a.input + b.input,
  output: a.output + b.output,
  cacheWrite: a.cacheWrite + b.cacheWrite,
  cacheRead: a.cacheRead + b.cacheRead
});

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
     * @param {Object[]} [call.tools] - Tool definitions
     * @param {Function} [call.runTool] - `(name, input)` → `{ content, isError }`
     * @param {number} [call.toolRounds] - The most rounds that may call a tool
     * @param {Object} [call.thinking] - The API's thinking setting; the model's default when absent
     * @returns {Promise<{ output: Object|null, usage: Object, stopReason: string|null }>}
     */
    complete: async ({ model, system, messages, schema, maxTokens, tools = [], runTool, toolRounds = 0, thinking }) => {
      const turns = [...messages];
      let usage = tokensOf();
      for (let round = 0; ; round++) {
        const canCall = tools.length > 0 && round < toolRounds;
        const response = await sdk().messages.create({
          model,
          max_tokens: maxTokens,
          ...(thinking ? { thinking } : {}),
          system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
          messages: turns,
          // A tool round's prefix is cached for the next round.
          ...(tools.length > 0 ? { tools, tool_choice: { type: canCall ? 'auto' : 'none' }, cache_control: { type: 'ephemeral' } } : {}),
          output_config: { format: { type: 'json_schema', schema } }
        });
        usage = addTokens(usage, tokensOf(response.usage));

        const calls = (response.content ?? []).filter((block) => block.type === 'tool_use');
        if (response.stop_reason === 'tool_use' && canCall && calls.length > 0) {
          const results = [];
          for (const call of calls) {
            const result = await Promise.resolve()
              .then(() => runTool(call.name, call.input))
              .catch((error) => ({ content: `The tool failed: ${error.message}`, isError: true }));
            results.push({ type: 'tool_result', tool_use_id: call.id, content: result.content, ...(result.isError ? { is_error: true } : {}) });
          }
          turns.push({ role: 'assistant', content: response.content }, { role: 'user', content: results });
          continue;
        }

        return {
          output: response.stop_reason === 'end_turn' ? parse(response.content) : null,
          usage,
          stopReason: response.stop_reason ?? null
        };
      }
    }
  };
};

module.exports = { createAnthropicModel };
