const { GUIDE_HITS } = require('./guideSearch');

/**
 * The answer model's one tool, `read_guide`: it searches and reads the help pack. It reads the loaded pack
 * and nothing else, so it cannot change any state.
 */

/** The most tool rounds one answer runs; the app's lookup call limit. */
const GUIDE_TOOL_ROUNDS = 3;
/** The most characters of entry text the tool returns over one answer. */
const GUIDE_TOOL_BUDGET = 30000;
const NEAR_ID_LIMIT = 5;

/** The name the pack's lookup prompt gives the tool. */
const READ_GUIDE = 'read_guide';

const READ_GUIDE_TOOL = Object.freeze({
  name: READ_GUIDE,
  description: 'Returns the text of guide sections and release notes. Pass `search` to find them by words, or pass `sections` to read them by the ids you have seen. A release\'s id, such as Changelog#3.11.0, returns its notes.',
  input_schema: {
    type: 'object',
    properties: {
      sections: { type: 'array', items: { type: 'string' }, description: 'Ids to read, each written Page#section.' },
      search: { type: 'string', description: 'Words to search the guide and the release notes for.' }
    },
    additionalProperties: false
  }
});

/** An entry as the model reads it: its text under its id. */
const sectionBlock = (entry) => `<section id="${entry.id}">\n${entry.text}\n</section>`;

const quoted = (text) => JSON.stringify(text);

const NO_ARGUMENTS = 'Pass `sections` with ids, or `search` with words.';

/**
 * The tool for one answer. It keeps what it returned, so the rounds of the answer share one budget and an
 * entry is never sent twice.
 *
 * @param {Object} options
 * @param {ReturnType<import('./guideSearch').createGuideIndex>} options.index
 * @param {Function} options.embed - Returns a query vector, or null
 * @param {Object[]} [options.held] - Entries the request already holds
 * @param {number} [options.budget]
 * @returns {{ run: Function }}
 */
const createGuideTool = ({ index, embed, held = [], budget = GUIDE_TOOL_BUDGET }) => {
  const sent = new Set(held.map((entry) => entry.id));
  let size = 0;

  const take = (entries, out) => {
    let full = false;
    for (const entry of entries) {
      if (sent.has(entry.id)) { out.have.push(entry.id); continue; }
      full ||= size + entry.text.length > budget;
      if (full) { out.over.push(entry.id); continue; }
      sent.add(entry.id);
      size += entry.text.length;
      out.text.push(sectionBlock(entry));
    }
  };

  return {
    /**
     * Run one tool call.
     *
     * @param {string} name - The tool the model called
     * @param {*} input - Its parsed input
     * @returns {Promise<{ content: string, isError: boolean }>}
     */
    run: async (name, input) => {
      const failed = (content) => ({ content, isError: true });
      if (name !== READ_GUIDE) return failed(`No tool is named ${quoted(String(name))}.`);
      if (!input || typeof input !== 'object') return failed(NO_ARGUMENTS);
      const written = (Array.isArray(input.sections) ? input.sections : typeof input.sections === 'string' ? input.sections.split(',') : [])
        .filter((id) => typeof id === 'string').map((id) => id.trim()).filter(Boolean);
      const words = typeof input.search === 'string' ? input.search.trim() : '';
      if (written.length === 0 && !words) return failed(NO_ARGUMENTS);

      const out = { text: [], have: [], over: [] };
      const notes = [];
      for (const id of written) {
        const ids = index.resolve(id);
        if (ids.length > 0) { take(ids.map((known) => index.get(known)), out); continue; }
        const near = index.keyword(id.replace(/[#:-]+/g, ' '), NEAR_ID_LIMIT);
        notes.push(`No section has the id ${quoted(id)}.${near.length > 0 ? ` Ids near it: ${near.join(', ')}.` : ''}`);
      }
      if (words) {
        const hits = index.search(words, { vector: await embed(words), limit: GUIDE_HITS, skip: sent, releaseNotes: true });
        if (hits.length === 0) notes.push(`No new section matches ${quoted(words)}.`);
        take(hits, out);
      }
      if (out.have.length > 0) notes.push(`You already have: ${out.have.join(', ')}.`);
      if (out.over.length > 0) notes.push(`Over the size limit of one answer, not returned: ${out.over.join(', ')}.`);

      return { content: [...out.text, ...notes].join('\n\n'), isError: false };
    }
  };
};

/** Whether an entry is a guide section with a wiki link. Release-notes entries have none. */
const isGuideSection = (entry) => typeof entry?.wikiUrl === 'string';

module.exports = { GUIDE_TOOL_ROUNDS, READ_GUIDE_TOOL, createGuideTool, isGuideSection, sectionBlock };
