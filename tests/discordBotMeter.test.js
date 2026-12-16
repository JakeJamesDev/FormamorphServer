import { describe, it, expect, beforeEach } from 'vitest';
import { createRequire } from 'module';
import { db } from './context.js';

const require = createRequire(import.meta.url);
const { DISCORD_BOT_DEFAULT } = require('../src/config/discordBot');
const { PAUSE_ALERT, liftCeiling } = require('../src/discordBot/ceiling');
const { REFUSED, createMeter } = require('../src/discordBot/meter');
const DiscordBotData = require('../src/models/DiscordBotData');
const DiscordHelpLog = require('../src/models/DiscordHelpLog');
const DiscordUsage = require('../src/models/DiscordUsage');

const HELP = '123456789012345678';
const USER = '223456789012345678';
const PLAYER = '423456789012345678';
const MESSAGE = '923456789012345678';
const SONNET = 'claude-sonnet-5-5';
const HAIKU = 'claude-haiku-5-5';

// Dollars per million tokens, so one token costs the price in micro-dollars.
const PRICES = {
  [SONNET]: { input: 3, output: 15, cacheWrite: 0, cacheRead: 0 },
  [HAIKU]: { input: 1, output: 5, cacheWrite: 0, cacheRead: 0 }
};
/** One call's tokens: 1000 input and 200 output, so 2000 micro-dollars on Haiku and 6000 on Sonnet. */
const TOKENS = { input: 1000, output: 200, cacheWrite: 0, cacheRead: 0 };
const NOW = new Date('2026-12-10T12:00:05.000Z');
const STARTED = '2026-12-10T11:00:00.000Z';

const MESSAGE_SUBJECT = { message: { id: MESSAGE, authorId: PLAYER } };
const PLAYER_SUBJECT = { player: { id: PLAYER, since: STARTED } };

let config;
let alerts;
let logs;

/** A model that answers with `result(request)`, or throws when that is an Error, and remembers each request. */
const fakeModel = (result = () => ({ output: { ok: true } })) => {
  const requests = [];
  return {
    requests,
    complete: async (request) => {
      requests.push(request);
      const made = await result(request);
      if (made instanceof Error) throw made;
      return { usage: TOKENS, stopReason: 'end_turn', ...made };
    }
  };
};

const meterOf = (model = fakeModel()) => createMeter({
  settings: () => config, model, now: () => NOW, alert: async (alert) => { alerts.push(alert); }, log: (line) => { logs.push(line); }
});

const usageRows = () => db.prepare('SELECT kind, model, player_id AS playerId, message_id AS messageId, cost_micros AS cost FROM discord_usage ORDER BY id').all();
const pauseRows = () => db.prepare('SELECT * FROM discord_ceiling_pause').all();

/** Usage already spent today, in micro-dollars, linked to nobody. */
const spent = (micros) => DiscordUsage.record({
  createdAt: '2026-12-10T08:00:00.000Z', kind: 'answer', model: HAIKU, playerId: null, messageId: null,
  tokens: { input: micros, output: 0, cacheWrite: 0, cacheRead: 0 }, price: PRICES[HAIKU]
});

const logPost = (messageId, authorId, createdAt) => DiscordHelpLog.record({
  messageId, channelId: HELP, authorId, content: 'How do I connect LM Studio?', replyTo: null, createdAt, imageCount: 0
});

const request = { system: 'You check.', messages: [{ role: 'user', content: 'Hi' }], maxTokens: 10 };

beforeEach(() => {
  for (const table of ['discord_usage', 'discord_ceiling_pause', 'discord_help_log', 'discord_replies', 'discord_last_forget']) db.prepare(`DELETE FROM ${table}`).run();
  config = { ...DISCORD_BOT_DEFAULT, enabled: true, channelId: HELP, userId: USER, prices: PRICES, dailyCeiling: 1 };
  alerts = [];
  logs = [];
});

describe('the gate', () => {
  /** Each row: the rule, the setting change, and the refusal reason. */
  const REFUSALS = [
    ['a switched-off bot', { enabled: false }, REFUSED.off],
    ['the admin pause', { paused: true }, REFUSED.paused],
    ["a role whose model has no price", { prices: { [SONNET]: PRICES[SONNET] } }, REFUSED.unpriced],
    ['no ceiling set', { dailyCeiling: null }, REFUSED.noCeiling]
  ];

  it.each(REFUSALS)('refuses a call under %s, with no model call, no usage row, no pause and no alert', async (_, change, reason) => {
    Object.assign(config, change);
    const model = fakeModel();

    expect(await meterOf(model).call({ role: 'check', subject: null, ...request })).toEqual({ status: 'refused', reason });
    expect(model.requests).toEqual([]);
    expect(usageRows()).toEqual([]);
    expect(pauseRows()).toEqual([]);
    expect(alerts).toEqual([]);
  });

  it('refuses a call on a day over the ceiling, and starts the pause with one alert', async () => {
    spent(1_000_000);
    const model = fakeModel();
    const meter = meterOf(model);

    expect(await meter.call({ role: 'check', subject: null, ...request })).toEqual({ status: 'refused', reason: REFUSED.ceiling });
    expect(await meter.call({ role: 'answer', subject: null, ...request })).toEqual({ status: 'refused', reason: REFUSED.ceiling });
    expect(model.requests).toEqual([]);
    expect(usageRows()).toHaveLength(1);
    expect(pauseRows()).toHaveLength(1);
    expect(alerts).toEqual([PAUSE_ALERT]);
  });

  it('checks the price of the role it calls: an unpriced answer model refuses the answer, not the check', async () => {
    config.prices = { [HAIKU]: PRICES[HAIKU] };
    const meter = meterOf();

    expect((await meter.call({ role: 'answer', subject: null, ...request })).status).toBe('refused');
    expect((await meter.call({ role: 'check', subject: null, ...request })).status).toBe('done');
  });
});

describe('a call', () => {
  it('returns the model result, and records its usage', async () => {
    const model = fakeModel(() => ({ output: { verdict: 'clean' } }));

    const called = await meterOf(model).call({ role: 'check', subject: null, ...request });

    expect(called).toEqual({ status: 'done', result: { usage: TOKENS, stopReason: 'end_turn', output: { verdict: 'clean' } } });
    expect(model.requests).toEqual([{ ...request, model: HAIKU }]);
    expect(usageRows()).toEqual([{ kind: 'check', model: HAIKU, playerId: null, messageId: null, cost: 2000 }]);
  });

  it('returns failed on a model error, logs it, and records no usage', async () => {
    const called = await meterOf(fakeModel(() => new Error('overloaded'))).call({ role: 'check', subject: null, ...request });

    expect(called).toEqual({ status: 'failed' });
    expect(logs).toEqual(['Discord bot: the check call failed (overloaded).']);
    expect(usageRows()).toEqual([]);
  });

  /** Each row: the role, the model it calls, its usage kind, and its failure line. */
  const ROLE_ROWS = [
    ['check', HAIKU, 'check', 'the check call failed'],
    ['answer', SONNET, 'answer', 'the answer call failed'],
    ['imageRead', HAIKU, 'check', 'the image read failed'],
    ['note', HAIKU, 'note', 'the note call failed'],
    ['summary', HAIKU, 'note', 'a thread summary failed']
  ];

  it.each(ROLE_ROWS)('role %s calls %s, records kind %s, and logs "%s" on a failure', async (role, modelId, kind, line) => {
    const model = fakeModel();
    await meterOf(model).call({ role, subject: null, ...request });
    await meterOf(fakeModel(() => new Error('down'))).call({ role, subject: null, ...request });

    expect(model.requests[0].model).toBe(modelId);
    expect(usageRows().map((row) => [row.kind, row.model])).toEqual([[kind, modelId]]);
    expect(logs).toEqual([`Discord bot: ${line} (down).`]);
  });

  it('records the price read at the gate, when the price goes during the call', async () => {
    const model = fakeModel(() => {
      config = { ...config, prices: { [SONNET]: PRICES[SONNET] } };
      return { output: {} };
    });

    expect((await meterOf(model).call({ role: 'check', subject: null, ...request })).status).toBe('done');
    expect(usageRows()).toEqual([expect.objectContaining({ model: HAIKU, cost: 2000 })]);
  });

  it('calls the model the gate read, when the model changes during an earlier call', async () => {
    const model = fakeModel();
    const meter = meterOf(model);
    await meter.call({ role: 'check', subject: null, ...request });
    config = { ...config, models: { ...config.models, check: SONNET } };
    await meter.call({ role: 'check', subject: null, ...request });

    expect(model.requests.map(({ model: id }) => id)).toEqual([HAIKU, SONNET]);
  });
});

describe('who a usage row names', () => {
  /** Each row: the case, the subject, a setup before the call, what the call does meanwhile, and who the row names. */
  const LINKS = [
    ['a message still logged', MESSAGE_SUBJECT, () => logPost(MESSAGE, PLAYER, STARTED), () => {}, [PLAYER, MESSAGE]],
    ['a message deleted during the call', MESSAGE_SUBJECT, () => logPost(MESSAGE, PLAYER, STARTED),
      () => DiscordBotData.forgetMessages([MESSAGE], USER), [null, null]],
    ['a message forgotten during the call', MESSAGE_SUBJECT, () => logPost(MESSAGE, PLAYER, STARTED),
      () => DiscordBotData.forgetPlayer(PLAYER, USER, '2026-12-10T12:00:01.000Z'), [null, null]],
    ['a player with activity', PLAYER_SUBJECT, () => logPost(MESSAGE, PLAYER, STARTED), () => {}, [PLAYER, null]],
    ['a player with no activity', PLAYER_SUBJECT, () => {}, () => {}, [null, null]],
    ['a player forgotten during the call', PLAYER_SUBJECT, () => logPost(MESSAGE, PLAYER, STARTED),
      () => DiscordBotData.forgetPlayer(PLAYER, USER, '2026-12-10T12:00:01.000Z'), [null, null]],
    ['a player forgotten before the call but after the work started, who posted since', PLAYER_SUBJECT, () => {
      logPost(MESSAGE, PLAYER, STARTED);
      DiscordBotData.forgetPlayer(PLAYER, USER, '2026-12-10T11:30:00.000Z');
      logPost('933456789012345678', PLAYER, '2026-12-10T11:45:00.000Z');
    }, () => {}, [null, null]],
    ['no subject', null, () => logPost(MESSAGE, PLAYER, STARTED), () => {}, [null, null]]
  ];

  it.each(LINKS)('%s', async (_, subject, setup, during, [playerId, messageId]) => {
    setup();
    const model = fakeModel(() => {
      during();
      return { output: {} };
    });

    expect((await meterOf(model).call({ role: 'check', subject, ...request })).status).toBe('done');
    expect(usageRows()).toEqual([expect.objectContaining({ playerId, messageId })]);
  });
});

describe('the ceiling after a call', () => {
  it('starts the pause and alerts once on the call that reaches it, and refuses the next', async () => {
    spent(999_000);
    const meter = meterOf();

    expect((await meter.call({ role: 'check', subject: null, ...request })).status).toBe('done');
    expect(pauseRows()).toHaveLength(1);
    expect(alerts).toEqual([PAUSE_ALERT]);
    expect(await meter.call({ role: 'check', subject: null, ...request })).toEqual({ status: 'refused', reason: REFUSED.ceiling });
  });

  it('sends no second alert when a call crosses again after a resume', async () => {
    spent(999_000);
    const meter = meterOf();
    await meter.call({ role: 'check', subject: null, ...request });
    liftCeiling(NOW, USER);

    expect((await meter.call({ role: 'check', subject: null, ...request })).status).toBe('done');
    expect(alerts).toEqual([PAUSE_ALERT]);
  });

  it('starts one pause and sends one alert when two calls that run together cross it together', async () => {
    spent(999_000);
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    const meter = meterOf(fakeModel(async () => {
      await held;
      return { output: {} };
    }));

    const both = Promise.all([0, 1].map(() => meter.call({ role: 'check', subject: null, ...request })));
    release();

    expect((await both).map(({ status }) => status)).toEqual(['done', 'done']);
    expect(usageRows()).toHaveLength(3);
    expect(pauseRows()).toHaveLength(1);
    expect(alerts).toEqual([PAUSE_ALERT]);
  });

  it('checks the ceiling the gate read, when the ceiling goes during the call', async () => {
    spent(999_000);
    const meter = meterOf(fakeModel(() => {
      config = { ...config, dailyCeiling: null };
      return { output: {} };
    }));

    await meter.call({ role: 'check', subject: null, ...request });

    expect(pauseRows()).toHaveLength(1);
    expect(alerts).toEqual([PAUSE_ALERT]);
  });
});

describe('the probe', () => {
  it('says yes for no roles and for priced roles, and makes no call and no row', () => {
    const model = fakeModel();
    const meter = meterOf(model);

    expect(meter.probe()).toBe(true);
    expect(meter.probe(['check', 'answer', 'imageRead', 'note', 'summary'])).toBe(true);
    expect(model.requests).toEqual([]);
    expect(usageRows()).toEqual([]);
  });

  it('says no for a role whose model has no price, and yes for no roles', () => {
    config.prices = { [HAIKU]: PRICES[HAIKU] };
    const meter = meterOf();

    expect(meter.probe(['check', 'answer'])).toBe(false);
    expect(meter.probe(['check'])).toBe(true);
    expect(meter.probe()).toBe(true);
  });

  it.each([
    ['switched off', { enabled: false }], ['paused', { paused: true }], ['without a ceiling', { dailyCeiling: null }]
  ])('says no %s, with no pause row and no alert', (_, change) => {
    Object.assign(config, change);

    expect(meterOf().probe()).toBe(false);
    expect(pauseRows()).toEqual([]);
    expect(alerts).toEqual([]);
  });

  it('pauses a day already over the ceiling, and alerts once', () => {
    spent(1_000_000);
    const meter = meterOf();

    expect(meter.probe()).toBe(false);
    expect(meter.probe()).toBe(false);
    expect(pauseRows()).toHaveLength(1);
    expect(alerts).toEqual([PAUSE_ALERT]);
  });

  it('says yes, then the call refuses after the setting changed between them', async () => {
    const model = fakeModel();
    const meter = meterOf(model);

    expect(meter.probe(['check'])).toBe(true);
    config = { ...config, paused: true };

    expect(await meter.call({ role: 'check', subject: null, ...request })).toEqual({ status: 'refused', reason: REFUSED.paused });
    expect(model.requests).toEqual([]);
  });
});
