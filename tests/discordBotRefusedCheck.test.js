import { describe, it, expect, beforeEach } from 'vitest';
import { createRequire } from 'module';
import { db } from './context.js';

const require = createRequire(import.meta.url);
const Setting = require('../src/models/Setting');
const { DISCORD_BOT, DISCORD_BOT_DEFAULT } = require('../src/config/discordBot');
const { createBotCore } = require('../src/discordBot/core');
const { createQueryEmbedder } = require('../src/discordBot/queryEmbedder');
const { CHECK_SCHEMA } = require('../src/discordBot/persona');
const DiscordHelpLog = require('../src/models/DiscordHelpLog');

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
const PACK = { systemPrompts: { answer: 'unused', lookup: 'You are Morphie.' }, sections: [], changelog: [] };
const ANSWERABLE = { isSupportQuestion: true, answerable: true, needsHuman: false, explicit: false, title: 'LM Studio' };
const CONNECTED_AT = Date.parse('2026-12-10T12:00:00.000Z');
const FIRST = '900000000000000001';
const SECOND = '900000000000000002';
const THREAD = '523456789012345678';

const enabled = (extra = {}) => ({
  ...DISCORD_BOT_DEFAULT, enabled: true, channelId: HELP, userId: USER, prices: PRICES, dailyCeiling: 1, ...extra
});

/** A model whose check passes every message and whose answer replies; `checks` holds each check's content. */
const fakeModel = () => {
  const checks = [];
  return {
    checks,
    complete: async (request) => {
      const isCheck = request.schema === CHECK_SCHEMA;
      if (isCheck) checks.push(request.messages[0].content);
      const output = isCheck ? ANSWERABLE : { reply: 'Open **Settings**.', handoff: false };
      return { usage: { input: 10, output: 10, cacheWrite: 0, cacheRead: 0 }, output, stopReason: 'end_turn' };
    }
  };
};

/** A keyword-only embedder that runs `during` once, on the guide search of the next message. */
const searchHook = () => {
  const base = createQueryEmbedder({ models: {} });
  const hook = { during: null };
  return {
    hook,
    embedder: {
      ...base,
      query: async (text) => {
        const run = hook.during;
        hook.during = null;
        run?.();
        return base.query(text);
      }
    }
  };
};

/** A player's post in their own thread in #help. */
const message = (id, content, at) => ({
  type: 'message', id, channelId: THREAD, parentId: HELP, authorId: PLAYER, authorIsBot: false, content, createdAt: at
});

beforeEach(() => {
  for (const table of ['discord_usage', 'discord_ceiling_pause', 'discord_replies', 'discord_limit_counts', 'discord_help_log', 'discord_threads', 'settings']) {
    db.prepare(`DELETE FROM ${table}`).run();
  }
  Setting.set(DISCORD_BOT, enabled());
});

describe('a check the setting refuses after the gate', () => {
  it.each([
    ['a switch-off', { enabled: false }],
    ['the admin pause', { paused: true }]
  ])('under %s leaves the screen unset, and a later answer checks the message again', async (_, change) => {
    const model = fakeModel();
    const { hook, embedder } = searchHook();
    const core = createBotCore({
      settings: () => Setting.get(DISCORD_BOT), writeSettings: (value) => Setting.set(DISCORD_BOT, value), helpPack: () => PACK,
      model, embedder, alert: async () => {}, now: () => new Date(CONNECTED_AT + 60_000), log: () => {}
    });
    core.connected({ id: BOT, at: CONNECTED_AT });
    await core.handle({ type: 'thread', id: THREAD, parentId: HELP, creatorId: PLAYER, starter: null, name: 'Setup', archived: false });

    // The answer's gate passed; the setting changes during the guide search, before the check.
    hook.during = () => Setting.set(DISCORD_BOT, enabled(change));
    expect(await core.handle(message(FIRST, 'How do I connect LM Studio to Formamorph?', CONNECTED_AT + 1000))).toEqual([]);
    expect(model.checks).toEqual([]);
    expect(DiscordHelpLog.get(FIRST).screen).toBeNull();

    Setting.set(DISCORD_BOT, enabled());
    const actions = await core.handle(message(SECOND, 'It still says connection refused, what now?', CONNECTED_AT + 2000));

    expect(actions.filter(({ type }) => type === 'reply')).toHaveLength(1);
    expect(model.checks.some((content) => content.includes('How do I connect LM Studio to Formamorph?'))).toBe(true);
    expect(DiscordHelpLog.get(FIRST).screen).toBe('clean');
  });
});
