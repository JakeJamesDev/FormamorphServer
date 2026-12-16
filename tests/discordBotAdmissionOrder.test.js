import { describe, it, expect, beforeEach } from 'vitest';
import { createRequire } from 'module';
import { db } from './context.js';
import { servingEmbedder } from './discordEmbedder.js';

const require = createRequire(import.meta.url);
const Setting = require('../src/models/Setting');
const { DISCORD_BOT, DISCORD_BOT_DEFAULT } = require('../src/config/discordBot');
const { createBotCore } = require('../src/discordBot/core');
const DiscordIgnoredPlayer = require('../src/models/DiscordIgnoredPlayer');
const DiscordLimit = require('../src/models/DiscordLimit');
const DiscordUsage = require('../src/models/DiscordUsage');

// The first ask comes before the operating gates, so a stay-out changes nothing they would.
const HELP = '123456789012345678';
const BOT = '323456789012345678';
const ANNA = '423456789012345678';
const NOW = Date.parse('2026-12-10T12:00:00.000Z');
const SONNET = 'claude-sonnet-5-5';
const HAIKU = 'claude-haiku-5-5';
const PRICES = {
  [SONNET]: { input: 3, output: 15, cacheWrite: 3.75, cacheRead: 0.3 },
  [HAIKU]: { input: 1, output: 5, cacheWrite: 1.25, cacheRead: 0.1 }
};

const configure = (changes) => Setting.set(DISCORD_BOT, {
  ...DISCORD_BOT_DEFAULT, enabled: true, channelId: HELP, userId: '223456789012345678', prices: PRICES, dailyCeiling: 100,
  limits: { perHour: 50, perDay: 50 }, ...changes
});

const makeCore = () => {
  const alerts = [];
  const core = createBotCore({
    settings: () => Setting.get(DISCORD_BOT),
    writeSettings: () => {},
    helpPack: () => ({ systemPrompts: { answer: 'unused', lookup: 'You are Morphie.' }, sections: [], changelog: [] }),
    // A call to a model fails the check, so no reply goes out.
    model: { complete: async () => { throw new Error('no model in this test'); } },
    embedder: servingEmbedder({ embed: async () => null }),
    alert: async (alert) => { alerts.push(alert); },
    now: () => new Date(NOW + 3000),
    log: () => {}
  });
  core.connected({ id: BOT, at: NOW });

  return { core, alerts };
};

let nextId;
const say = (core, content) => core.handle({
  type: 'message', id: `9${String(nextId++).padStart(17, '0')}`, channelId: HELP, parentId: null, authorId: ANNA,
  authorIsBot: false, content, replyTo: null, createdAt: NOW
});

const pauses = () => db.prepare('SELECT * FROM discord_ceiling_pause').all();
const reactionRows = () => db.prepare("SELECT * FROM discord_limit_counts WHERE kind = 'reaction'").all();

beforeEach(() => {
  for (const table of ['discord_usage', 'discord_ceiling_pause', 'discord_replies', 'discord_limit_counts', 'discord_help_log', 'discord_ignored_players', 'settings']) {
    db.prepare(`DELETE FROM ${table}`).run();
  }
  nextId = 1;
});

describe('a stay-out before the operating gates', () => {
  it('starts no ceiling pause and sends no alert for a too-short message on a day over the ceiling', async () => {
    configure({ dailyCeiling: 0.00001 });
    DiscordUsage.record({
      createdAt: new Date(NOW).toISOString(), kind: 'answer', model: SONNET, playerId: null, messageId: null,
      tokens: { input: 1000, output: 1000, cacheWrite: 0, cacheRead: 0 }, price: PRICES[SONNET]
    });
    const { core, alerts } = makeCore();

    expect(await say(core, 'thanks')).toEqual([]);
    expect([pauses(), alerts]).toEqual([[], []]);

    // The day is over the ceiling: a message that gets past the first ask pauses it.
    await say(core, 'How do I connect LM Studio to Formamorph?');
    expect([pauses().length, alerts.length]).toEqual([1, 1]);
  });

  it('posts no ⏳ and writes no reaction row for an ignored player over the limit', async () => {
    configure({ limits: { perHour: 1, perDay: 1 } });
    DiscordLimit.claim({ playerId: ANNA, messageId: '1', kind: 'answer', createdAt: new Date(NOW).toISOString() });
    DiscordIgnoredPlayer.toggle(ANNA, new Date(NOW).toISOString());
    const { core } = makeCore();

    expect(await say(core, 'How do I connect LM Studio to Formamorph?')).toEqual([]);
    expect(reactionRows()).toEqual([]);

    DiscordIgnoredPlayer.toggle(ANNA, new Date(NOW).toISOString());
    expect(await say(core, 'How do I connect LM Studio to Formamorph?')).toMatchObject([{ type: 'react', emoji: '⏳' }]);
    expect(reactionRows()).toHaveLength(1);
  });
});
