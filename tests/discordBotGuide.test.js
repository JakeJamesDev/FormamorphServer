import { describe, it, expect, beforeEach } from 'vitest';
import { createRequire } from 'module';
import { db } from './context.js';
import { servingEmbedder } from './discordEmbedder.js';

const require = createRequire(import.meta.url);
const Setting = require('../src/models/Setting');
const { DISCORD_BOT, DISCORD_BOT_DEFAULT } = require('../src/config/discordBot');
const { createBotCore } = require('../src/discordBot/core');
const { createAnthropicModel } = require('../src/discordBot/anthropicModel');
const { releaseNoteEntries, createGuideIndex, decodeVector } = require('../src/discordBot/guideSearch');
const { READ_GUIDE_TOOL, createGuideTool } = require('../src/discordBot/guideTools');
const { SEARCH_PAST_ANSWERS_TOOL } = require('../src/discordBot/pastAnswers');
const { MINILM, MODELS, createQueryEmbedder } = require('../src/discordBot/queryEmbedder');
const { stripWikiLinks } = require('../src/discordBot/text');

// A slice of the 3.11.0 help pack: real sections, vectors and releases. `queries` holds MiniLM vectors of four
// player questions, embedded with the bot's model and weights.
const FIXTURE = require('./fixtures/discordHelpPack.json');
const { queries: QUERY_VECTORS, ...PACK } = FIXTURE;

const LM_STUDIO = 'How do I connect a local AI server like LM Studio?';
const IMPORT = 'how do I import a world someone sent me';
const NARRATOR = "the narrator keeps writing my character's actions for me";
const SAVE = 'my save file disappeared, how do I get it back';

const vectorOf = (query) => ({ ...MODELS[MINILM], model: MINILM, values: decodeVector(QUERY_VECTORS[query]) });

const HELP = '123456789012345678';
const USER = '223456789012345678';
const BOT = '323456789012345678';
const PLAYER = '423456789012345678';
const SONNET = 'claude-sonnet-5-5';
const HAIKU = 'claude-haiku-5-5';
const PRICES = {
  [SONNET]: { input: 3, output: 15, cacheWrite: 3.75, cacheRead: 0.3 },
  [HAIKU]: { input: 1, output: 5, cacheWrite: 1.25, cacheRead: 0.1 }
};
const ANSWERABLE = Object.freeze({ isSupportQuestion: true, answerable: true, needsHuman: false, explicit: false });
const CONNECTED_AT = Date.parse('2026-12-10T12:00:00.000Z');
const WIKI = 'https://github.com/JakeJamesDev/formamorph/wiki/';

/** An embedder that knows the fixture's query vectors. */
const fixtureEmbedder = (model = MINILM) => servingEmbedder({ model, traits: MODELS[MINILM], embed: async (text) => (QUERY_VECTORS[text] ? vectorOf(text).values : null) });

/** A model whose check lets every message through; `calls` holds the answer calls. */
const fakeModel = (output) => {
  const calls = [];
  return {
    calls,
    complete: async (request) => {
      const usage = { input: 1000, output: 200, cacheWrite: 0, cacheRead: 0 };
      if (request.model === HAIKU) return { usage, output: ANSWERABLE };
      calls.push(request);
      return { usage, output: typeof output === 'function' ? await output(request) : output };
    }
  };
};

const makeCore = ({ model, embedder = fixtureEmbedder(), pack = PACK }) => {
  const core = createBotCore({
    settings: () => Setting.get(DISCORD_BOT),
    writeSettings: (value) => Setting.set(DISCORD_BOT, value),
    helpPack: () => pack,
    model,
    embedder,
    alert: async () => {},
    now: () => new Date('2026-12-10T12:00:05.000Z'),
    log: () => {}
  });
  core.connected({ id: BOT, at: CONNECTED_AT });
  return core;
};

let nextId = 1;
const message = (content) => ({
  type: 'message',
  id: `9${String(nextId++).padStart(17, '0')}`,
  channelId: HELP,
  parentId: null,
  authorId: PLAYER,
  authorIsBot: false,
  content,
  createdAt: CONNECTED_AT + 1000
});

const sectionIdsIn = (content) => [...content.matchAll(/<section id="([^"]+)">/g)].map((match) => match[1]);

beforeEach(() => {
  for (const table of ['discord_usage', 'discord_ceiling_pause', 'discord_replies', 'discord_limit_counts', 'discord_help_log', 'discord_threads', 'settings']) db.prepare(`DELETE FROM ${table}`).run();
  Setting.set(DISCORD_BOT, { ...DISCORD_BOT_DEFAULT, enabled: true, channelId: HELP, userId: USER, prices: PRICES, dailyCeiling: 1 });
});

describe('guide search over the help pack', () => {
  const index = createGuideIndex(PACK);

  it('ranks a section by the words of its heading', () => {
    expect(index.keyword(LM_STUDIO, 3)[0]).toBe('Connect-Your-Own-AI#how-to-connect-lm-studio');
  });

  it('ranks by meaning where the words mislead', () => {
    // The keyword ranking puts a section that shares the words first; the vectors find the topic.
    expect(index.keyword(IMPORT, 1)).toEqual(['Feedback#correct-formamorphs-text']);
    expect(index.semantic(vectorOf(IMPORT), 1)).toEqual(['Library#how-to-import-a-world']);
    expect(index.keyword(NARRATOR, 1)).toEqual(['Glossary#-entities-and-memory']);
    expect(index.semantic(vectorOf(NARRATOR), 1)).toEqual(['How-to-Play#how-to-take-an-action']);
  });

  it('merges both rankings into the top hits', () => {
    const top = (query, limit = 3) => index.search(query, { vector: vectorOf(query), limit }).map((section) => section.id);

    expect(top(LM_STUDIO)[0]).toBe('Connect-Your-Own-AI#how-to-connect-lm-studio');
    expect(top(IMPORT)[0]).toBe('Library#how-to-import-a-world');
    expect(top(NARRATOR)[0]).toBe('How-to-Play#how-to-take-an-action');
    expect(top(SAVE).some((id) => id.startsWith('Saves-and-Backup#'))).toBe(true);
  });

  it('searches on keywords alone without a query vector', () => {
    expect(index.search(LM_STUDIO, { limit: 1 })[0].id).toBe('Connect-Your-Own-AI#how-to-connect-lm-studio');
  });

  it('keeps release notes out of the top hits unless asked', () => {
    const query = 'built-in engine loads models on Linux';
    expect(index.search(query, { limit: 5 }).every((entry) => entry.page !== 'Changelog')).toBe(true);
    expect(index.search(query, { limit: 5, releaseNotes: true })[0].id).toMatch(/^Changelog#3\.(6|5)\.2-/);
  });
});

describe('release notes as entries', () => {
  it('splits each release at its groups, under ids that name the version', () => {
    const entries = releaseNoteEntries(PACK);

    expect(entries.map((entry) => entry.id)).toEqual([
      'Changelog#3.6.2-minor-changes-added',
      'Changelog#3.6.2-minor-changes-fixed',
      'Changelog#3.5.2-minor-changes-fixed'
    ]);
    expect(entries[1].text).toContain('The built-in engine loads models again in the Linux and macOS desktop apps.');
  });

  it('splits a long group at its bullets, losing no line', () => {
    const bullets = Array.from({ length: 40 }, (_, at) => `  - **Fix ${at}.** ${'word '.repeat(40).trim()}`);
    const markdown = ['### Minor Changes', '', '#### 🔧 Fixed', '', '- **👤 User-facing**', ...bullets].join('\n');
    const entries = releaseNoteEntries({ changelog: [{ version: '9.0.0', tagline: 't', markdown }] });

    expect(entries.length).toBeGreaterThan(1);
    expect(entries.every((entry) => entry.text.length <= 6000)).toBe(true);
    expect(entries.map((entry) => entry.id)).toEqual(entries.map((_, at) => `Changelog#9.0.0-minor-changes-fixed${at === 0 ? '' : `-part-${at + 1}`}`));
    for (const bullet of bullets) expect(entries.some((entry) => entry.text.includes(bullet))).toBe(true);
  });
});

describe('the read_guide tool', () => {
  const index = createGuideIndex(PACK);
  const embed = async (text) => (QUERY_VECTORS[text] ? vectorOf(text) : null);

  it('reads sections by id, and a release by its version', async () => {
    const tool = createGuideTool({ index, embed });
    const { content, isError } = await tool.run('read_guide', { sections: ['Library#how-to-import-a-world', 'Changelog#3.6.2'] });

    expect(isError).toBe(false);
    expect(sectionIdsIn(content)).toEqual(['Library#how-to-import-a-world', 'Changelog#3.6.2-minor-changes-added', 'Changelog#3.6.2-minor-changes-fixed']);
  });

  it('finds a section by its anchor alone, and names ids near an unknown one', async () => {
    const tool = createGuideTool({ index, embed });

    expect(sectionIdsIn((await tool.run('read_guide', { sections: ['how-to-connect-lm-studio'] })).content)).toEqual(['Connect-Your-Own-AI#how-to-connect-lm-studio']);
    const { content } = await tool.run('read_guide', { sections: ['Library#import-worlds'] });
    expect(content).toMatch(/^No section has the id "Library#import-worlds"\. Ids near it: .*Library#how-to-import-a-world/);
  });

  it('never returns a section the request already holds', async () => {
    const held = [index.get('Library#how-to-import-a-world')];
    const tool = createGuideTool({ index, embed, held });
    const { content } = await tool.run('read_guide', { search: IMPORT, sections: ['Library#how-to-import-a-world'] });

    expect(sectionIdsIn(content)).not.toContain('Library#how-to-import-a-world');
    expect(sectionIdsIn(content).length).toBeGreaterThan(0);
    expect(content).toContain('You already have: Library#how-to-import-a-world.');
  });

  it('stops at its budget and names what it left out', async () => {
    const tool = createGuideTool({ index, embed, budget: 1500 });
    const { content } = await tool.run('read_guide', { search: LM_STUDIO });
    const returned = sectionIdsIn(content).map((id) => index.get(id).text.length);

    expect(returned.reduce((sum, n) => sum + n, 0)).toBeLessThanOrEqual(1500);
    expect(content).toMatch(/Over the size limit of one answer, not returned: /);
  });

  it('refuses another tool name and an empty call', async () => {
    const tool = createGuideTool({ index, embed });

    expect(await tool.run('delete_messages', { sections: ['Home#-formamorph-wiki'] })).toEqual({ content: 'No tool is named "delete_messages".', isError: true });
    expect((await tool.run('read_guide', {})).isError).toBe(true);
  });
});

describe('the query model', () => {
  it('loads once, however many questions it embeds', async () => {
    let loads = 0;
    const load = async () => { loads++; return async (text) => Float32Array.of(text.length); };
    const embedder = createQueryEmbedder({ models: { [MINILM]: { ...MODELS[MINILM], load } }, log: () => {} });
    const [first, second] = await Promise.all([embedder.load(MINILM), embedder.load(MINILM)]);
    expect(second).toBe(first);
    embedder.serve(first);
    await Promise.all([embedder.query('a'), embedder.query('bb')]);
    expect(Array.from((await embedder.query('ccc')).values)).toEqual([3]);
    expect(loads).toBe(1);
  });

  it('falls back to keywords when it does not load, without retrying per message', async () => {
    let loads = 0;
    const logs = [];
    const load = async () => { loads++; throw new Error('offline'); };
    const embedder = createQueryEmbedder({ models: { [MINILM]: { ...MODELS[MINILM], load } }, log: (line) => logs.push(line) });

    expect(await embedder.load(MINILM)).toBeNull();
    expect(await embedder.query('How do I save?')).toBeNull();
    expect(loads).toBe(1);
    expect(logs).toHaveLength(1);
  });

  it('is known by the name that the pack gives it', () => {
    expect(createQueryEmbedder().knows(PACK.model)).toBe(true);
  });
});

describe('an answer from the guide', () => {
  it('gives Sonnet the top hits and only the read-only read_guide and search_past_answers tools', async () => {
    const model = fakeModel({ reply: 'Open the **Library**, then **Import**.', handoff: false, sectionId: null });
    await makeCore({ model }).handle(message(IMPORT));
    const [call] = model.calls;

    expect(call.tools).toEqual([READ_GUIDE_TOOL, SEARCH_PAST_ANSWERS_TOOL]);
    expect(call.toolRounds).toBeGreaterThan(0);
    const ids = sectionIdsIn(call.messages[0].content);
    expect(ids).toHaveLength(5);
    expect(ids[0]).toBe('Library#how-to-import-a-world');
    expect(call.messages[0].content.endsWith(`<player_message>\n${IMPORT}\n</player_message>`)).toBe(true);
  });

  it('runs the model\'s tool calls through read_guide', async () => {
    const model = fakeModel(async (request) => {
      const { content } = await request.runTool('read_guide', { sections: ['Changelog#3.5.2'] });
      return { reply: content.includes('error 127') ? 'Update to 3.5.2.' : 'No notes.', handoff: false, sectionId: null };
    });
    const [, action] = await makeCore({ model }).handle(message('The built-in engine fails with error 127 on Linux'));

    expect(action.parts).toEqual(['Update to 3.5.2.']);
  });

  it('ends with the one wiki link of the section it used, wrapped against an embed', async () => {
    const model = fakeModel({ reply: 'Open the **Library** and press **Import**.', handoff: false, sectionId: 'Library#how-to-import-a-world' });
    const [, action] = await makeCore({ model }).handle(message(IMPORT));

    expect(action.parts).toEqual([`Open the **Library** and press **Import**.\n\n📖 Read more: [How to Import a World](<${WIKI}Library#how-to-import-a-world>)`]);
  });

  it('removes wiki links the model wrote itself', async () => {
    const reply = `See [Import](${WIKI}Library#how-to-export-a-world) or ${WIKI}Home here.`;
    const model = fakeModel({ reply, handoff: false, sectionId: 'Library#how-to-import-a-world' });
    const [, action] = await makeCore({ model }).handle(message(IMPORT));
    const text = action.parts.join('\n');

    expect(text.match(/https?:\/\//g)).toHaveLength(1);
    expect(text).toBe(`See Import or  here.\n\n📖 Read more: [How to Import a World](<${WIKI}Library#how-to-import-a-world>)`);
  });

  it('links a section the model named by its anchor alone', async () => {
    const model = fakeModel({ reply: 'Open the **Library**.', handoff: false, sectionId: 'how-to-import-a-world' });
    const [, action] = await makeCore({ model }).handle(message(IMPORT));

    expect(action.parts).toEqual([`Open the **Library**.

📖 Read more: [How to Import a World](<${WIKI}Library#how-to-import-a-world>)`]);
  });

  it('still posts the link when the reply was only a wiki link', async () => {
    const model = fakeModel({ reply: `${WIKI}Library#how-to-import-a-world`, handoff: false, sectionId: 'Library#how-to-import-a-world' });
    const [, action] = await makeCore({ model }).handle(message(IMPORT));

    expect(action.parts).toEqual([`📖 Read more: [How to Import a World](<${WIKI}Library#how-to-import-a-world>)`]);
  });

  it('names the section by its heading, whatever signs the heading holds', async () => {
    const heading = 'The [WORLD] block and `world_*` files';
    const pack = { ...PACK, sections: PACK.sections.map((section) => (section.id === 'Library#how-to-import-a-world' ? { ...section, heading } : section)) };
    const model = fakeModel({ reply: 'Open the **Library**.', handoff: false, sectionId: 'Library#how-to-import-a-world' });
    const [, action] = await makeCore({ model, pack }).handle(message(IMPORT));

    expect(action.parts[0].split('\n').at(-1))
      .toBe('📖 Read more: [The (WORLD) block and \\`world\\_\\*\\` files]' + `(<${WIKI}Library#how-to-import-a-world>)`);
  });

  it('adds no link for an unknown section or release notes', async () => {
    for (const sectionId of ['Library#no-such-section', 'Changelog#3.6.2-minor-changes-fixed', null]) {
      const model = fakeModel({ reply: 'Update to the newest release.', handoff: false, sectionId });
      const [, action] = await makeCore({ model }).handle(message(IMPORT));
      expect(action.parts).toEqual(['Update to the newest release.']);
    }
  });

  it('keeps the link and the mention when an answer is cut to three messages', async () => {
    const reply = ['a', 'b', 'c', 'd'].map((letter) => letter.repeat(1999)).join('\n\n');
    const model = fakeModel({ reply, handoff: true, sectionId: 'Library#how-to-import-a-world' });
    const [, action] = await makeCore({ model }).handle(message(IMPORT));

    expect(action.parts).toHaveLength(3);
    expect(action.parts.every((part) => part.length <= 2000)).toBe(true);
    expect(action.parts[2].endsWith(`\n\n📖 Read more: [How to Import a World](<${WIKI}Library#how-to-import-a-world>)\n<@${USER}>`)).toBe(true);
  });

  it('searches on keywords when the query model is not the pack\'s', async () => {
    const model = fakeModel({ reply: 'Hi there, friend.', handoff: false, sectionId: null });
    await makeCore({ model, embedder: fixtureEmbedder('another-model') }).handle(message(IMPORT));

    expect(sectionIdsIn(model.calls[0].messages[0].content)[0]).toBe('Feedback#correct-formamorphs-text');
  });
});

describe('the worth-answering check', () => {
  it('reads the same top sections as the answer, cut short, before the quoted message', async () => {
    const checks = [];
    const answers = [];
    const model = {
      complete: async (request) => {
        const usage = { input: 1000, output: 200, cacheWrite: 0, cacheRead: 0 };
        if (request.model === HAIKU) { checks.push(request); return { usage, output: ANSWERABLE }; }
        answers.push(request);
        return { usage, output: { reply: 'Hi there, friend.', handoff: false, sectionId: null } };
      }
    };
    await makeCore({ model }).handle(message(IMPORT));
    const content = checks[0].messages[0].content;
    const checkIds = [...content.matchAll(/<section id="([^"]+)" title="[^"]*">/g)].map((match) => match[1]);

    expect(checkIds).toEqual(sectionIdsIn(answers[0].messages[0].content));
    expect(checkIds[0]).toBe('Library#how-to-import-a-world');
    for (const block of content.split('</section>').slice(0, -1)) expect(block.length).toBeLessThan(500);
    expect(content.endsWith(`<player_message>\n${IMPORT}\n</player_message>`)).toBe(true);
  });
});

describe('the release list in the prompt', () => {
  it('names each release, newest first, after the Discord rules', async () => {
    const model = fakeModel({ reply: 'Hi there, friend.', handoff: false, sectionId: null });
    await makeCore({ model }).handle(message(IMPORT));
    const { system } = model.calls[0];

    expect(system.startsWith(PACK.systemPrompts.lookup)).toBe(true);
    expect(system).toMatch(/Releases, newest first:\n- 3\.6\.2 \(newest\): the built-in engine loads models on Linux and macOS again\n- 3\.5\.2: /);
    expect(system.indexOf('Discord rules')).toBeLessThan(system.indexOf('Releases, newest first'));
  });
});

describe('the tool loop', () => {
  const usage = { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 2, cache_read_input_tokens: 1 };
  const toolUse = (id) => ({ stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name: 'read_guide', input: { search: 'import' } }], usage });
  const answer = { stop_reason: 'end_turn', content: [{ type: 'text', text: '{"reply":"Hi","handoff":false,"sectionId":null}' }], usage };

  const run = async (responses, toolRounds) => {
    const requests = [];
    const ran = [];
    const model = createAnthropicModel({ client: { messages: { create: async (request) => { requests.push(structuredClone(request)); return responses.shift(); } } } });
    const result = await model.complete({
      model: SONNET, system: 'S', messages: [{ role: 'user', content: 'Q' }], schema: { type: 'object' }, maxTokens: 50,
      tools: [READ_GUIDE_TOOL], toolRounds,
      runTool: async (name, input) => { ran.push([name, input]); return { content: 'section text', isError: false }; }
    });
    return { result, requests, ran };
  };

  it('runs each tool call, sends its result back, and sums the usage of every round', async () => {
    const { result, requests, ran } = await run([toolUse('t1'), answer], 3);

    expect(ran).toEqual([['read_guide', { search: 'import' }]]);
    expect(requests[1].messages.at(-1)).toEqual({ role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'section text' }] });
    expect(result).toEqual({ output: { reply: 'Hi', handoff: false, sectionId: null }, usage: { input: 20, output: 10, cacheWrite: 4, cacheRead: 2 }, stopReason: 'end_turn' });
  });

  it('offers no tool call in the round after the limit', async () => {
    const { result, requests, ran } = await run([toolUse('t1'), toolUse('t2'), answer], 2);

    expect(ran).toHaveLength(2);
    expect(requests.map((request) => request.tool_choice.type)).toEqual(['auto', 'auto', 'none']);
    expect(result.output).toEqual({ reply: 'Hi', handoff: false, sectionId: null });
  });
});

describe('stripWikiLinks', () => {
  it('leaves links outside the wiki alone', () => {
    expect(stripWikiLinks('Get it at https://lmstudio.ai today.', WIKI)).toBe('Get it at https://lmstudio.ai today.');
  });
});
