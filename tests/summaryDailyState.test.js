import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'module';
import { db } from './context.js';
import { createUser, freshRequire, seedFeedback } from './helpers.js';

const require = createRequire(import.meta.url);
const { buildSummary } = require('../src/utils/summary');
const PatreonLink = require('../src/models/PatreonLink');
const Report = require('../src/models/Report');
const Setting = require('../src/models/Setting');
const StorageDay = require('../src/models/StorageDay');
const { setProbe, resetProbe } = require('../src/utils/storageCheck');
const { PATREON_RECONCILE_FAILURES } = require('../src/config/settings');
const { DAY_MS } = require('../src/config/time');

const NOW = new Date('2026-12-04T09:00:00.000Z');
const END = '2026-12-03';
const LAST_WEEK = '2026-11-26';
const DISK = 'disk:storage+data';
const at = (day, time = '12:00:00.000') => `${day}T${time}Z`;
const ago = (days) => new Date(NOW.getTime() - days * DAY_MS).toISOString();

const daily = (options = {}) => buildSummary('daily', { now: NOW, ...options });
const callouts = (code, options) => daily(options).callouts.filter((entry) => entry.code === code);

let links = 0;
const patreonLink = ({ checkedAt, createdAt = ago(30), tier = 'supporter', patreonUserId = `summary-patreon-${(links += 1)}` } = {}) => {
  const user = createUser();
  db.prepare(`
    INSERT INTO patreon_links (user_id, patreon_user_id, tier, pledge_start, checked_at, created_at)
    VALUES (?, ?, ?, '2026-01-15T00:00:00.000Z', ?, ?)
  `).run(user.id, patreonUserId, tier, checkedAt, createdAt);
  return user;
};

let mails = 0;
const mail = (count, { status = 'delivered', bounceType = null, sentAt = ago(1) } = {}) => {
  const insert = db.prepare(`
    INSERT INTO mail_log (id, user_id, kind, message_id, status, bounce_type, sent_at, status_at)
    VALUES (?, NULL, 'verify', NULL, ?, ?, ?, ?)
  `);
  for (let index = 0; index < count; index += 1) insert.run(`summary-mail-${(mails += 1)}`, status, bounceType, sentAt, sentAt);
};
const hardBounces = (count) => mail(count, { status: 'bounced', bounceType: 'hard' });
const complaints = (count) => mail(count, { status: 'complained' });

const disk = (day, used, total = 1000, measuredAt = at(day), id = DISK) => StorageDay.replace(day, [
  { name: `${id}:total`, bytes: total, files: null },
  { name: `${id}:used`, bytes: used, files: null }
], measuredAt);

let worlds = 0;
const world = (moderationState = 'approved') => {
  const author = createUser();
  const id = `summary-world-${(worlds += 1)}`;
  db.prepare(`
    INSERT INTO worlds (id, kind, name, description, author_id, thumbnail_file, content_file, visibility, moderation_state)
    VALUES (?, 'world', 'Sedge Landing', 'd', ?, 'thumbs/sedge.png', 'c.json', 'public', ?)
  `).run(id, author.id, moderationState);
  return id;
};

const report = (targetId) => Report.create({ reporterId: createUser().id, targetKind: 'listing', targetId, category: 'spam' });

beforeEach(() => {
  db.exec('DELETE FROM mail_log; DELETE FROM storage_days');
});

afterEach(() => {
  resetProbe();
});

/** The Summary modules, loaded again with Patreon's env removed. */
const withoutPatreon = (build) => {
  const chain = ['../src/config/patreon', '../src/utils/summaryState', '../src/utils/summaryDaily', '../src/utils/summary'];
  vi.stubEnv('PATREON_CAMPAIGN_ID', '');
  for (const path of chain) freshRequire(path);
  try {
    return build(freshRequire('../src/utils/summary').buildSummary);
  } finally {
    vi.unstubAllEnvs();
    for (const path of chain) freshRequire(path);
  }
};

describe('the daily Summary’s state sections', () => {
  it('each carry the time of their read', () => {
    disk('2026-12-04', 100, 1000, at('2026-12-04', '08:00:00.000'));
    mail(10);

    const summary = daily();

    expect(summary.patreon.readAt).toBe(NOW.toISOString());
    expect(summary.mail.readAt).toBe(NOW.toISOString());
    expect(summary.queues.readAt).toBe(NOW.toISOString());
    // Storage is as the last check stored it, so a stopped check shows as an old time.
    expect(summary.storage.readAt).toBe(at('2026-12-04', '08:00:00.000'));
  });

  it('ignore the end day', () => {
    patreonLink({ checkedAt: ago(1) });
    mail(10);
    disk(END, 300);
    report(world());

    const yesterday = daily();
    const earlier = daily({ endDay: '2026-11-01' });

    // The Patreon section's `supporters` are end-day counts, so only they differ.
    const { supporters: earlierSupporters, ...earlierPatreon } = earlier.patreon;
    const { supporters: yesterdaySupporters, ...yesterdayPatreon } = yesterday.patreon;
    expect(earlierPatreon).toEqual(yesterdayPatreon);
    expect(earlierSupporters.end.day).not.toBe(yesterdaySupporters.end.day);
    for (const section of ['mail', 'storage', 'queues']) expect(earlier[section]).toEqual(yesterday[section]);
  });

  it('are null, and raise nothing, on a server with no Patreon setup, no mail history, and no storage measurement', () => {
    Setting.set(PATREON_RECONCILE_FAILURES, 5);
    patreonLink({ checkedAt: ago(6) });

    const summary = withoutPatreon((build) => build('daily', { now: NOW }));

    const stateCodes = ['reconcile_failing', 'pledge_unconfirmed_near', 'mail_rates', 'disk_level'];

    expect(summary).toMatchObject({ patreon: null, mail: null, storage: null });
    expect(summary.callouts.filter((entry) => stateCodes.includes(entry.code))).toEqual([]);
  });

  it('name no account, Patreon user, username, or email', () => {
    const user = createUser({ username: 'state-private-name', email: 'state-private@example.test' });
    db.prepare(`
      INSERT INTO patreon_links (user_id, patreon_user_id, tier, pledge_start, checked_at, created_at)
      VALUES (?, 'state-private-patreon', 'supporter_top', '2026-01-15T00:00:00.000Z', ?, ?)
    `).run(user.id, ago(4), ago(40));
    seedFeedback({ reporter: user, category: 'crash', createdAt: at(END) });
    seedFeedback({ reporter: user, category: 'crash', createdAt: at(END) });
    mail(200);
    hardBounces(10);
    disk(END, 950);

    const json = JSON.stringify(daily());

    for (const trace of [user.id, 'state-private-patreon', 'state-private-name', 'state-private@example.test']) {
      expect(json).not.toContain(trace);
    }
  });
});

describe('the Patreon section', () => {
  it('has the reconcile’s failures in a row, and zero with none stored', () => {
    expect(daily().patreon.reconcileFailures).toBe(0);

    Setting.set(PATREON_RECONCILE_FAILURES, 2);

    expect(daily().patreon.reconcileFailures).toBe(2);
  });

  it('ages the oldest unconfirmed pledge among links with a Tier, in days', () => {
    patreonLink({ checkedAt: ago(0.5) });
    patreonLink({ checkedAt: ago(2.5) });
    patreonLink({ checkedAt: ago(9), tier: null });

    expect(daily().patreon.oldestUnconfirmedDays).toBe(2.5);
  });

  it('floors the age to a tenth of a day, so no exact check time is given', () => {
    patreonLink({ checkedAt: new Date(NOW.getTime() - 2.99 * DAY_MS).toISOString() });

    expect(daily().patreon.oldestUnconfirmedDays).toBe(2.9);
  });

  it('ages a tiered link never checked from when it was made', () => {
    patreonLink({ checkedAt: null, createdAt: ago(4) });

    expect(daily().patreon.oldestUnconfirmedDays).toBe(4);
  });

  it('has a null age with no link that holds a Tier', () => {
    patreonLink({ checkedAt: ago(9), tier: null });

    expect(daily().patreon.oldestUnconfirmedDays).toBeNull();
  });
});

describe('reconcile_failing', () => {
  it('is raised at 3 failures in a row, the level of the admin alert', () => {
    Setting.set(PATREON_RECONCILE_FAILURES, 3);

    expect(callouts('reconcile_failing')).toEqual([{ code: 'reconcile_failing', value: 3, limit: 3 }]);
  });

  it('raises nothing at 2', () => {
    Setting.set(PATREON_RECONCILE_FAILURES, 2);

    expect(callouts('reconcile_failing')).toEqual([]);
  });
});

describe('pledge_unconfirmed_near', () => {
  it('is raised when a link with a Tier has gone 3 days unconfirmed', () => {
    patreonLink({ checkedAt: ago(3) });

    expect(callouts('pledge_unconfirmed_near')).toEqual([{ code: 'pledge_unconfirmed_near', value: 3, limit: 3 }]);
  });

  it('raises nothing just under 3 days', () => {
    patreonLink({ checkedAt: new Date(NOW.getTime() - 3 * DAY_MS + 1000).toISOString() });

    expect(callouts('pledge_unconfirmed_near')).toEqual([]);
  });

  it('raises nothing for an old check on a link with no Tier', () => {
    patreonLink({ checkedAt: ago(10), tier: null });

    expect(callouts('pledge_unconfirmed_near')).toEqual([]);
  });
});

describe('the mail section', () => {
  it('has each 7-day rate with the level it reaches, and whether the rates are measured', () => {
    mail(190);
    hardBounces(10);
    mail(5, { sentAt: ago(8) });

    expect(daily().mail).toEqual({
      readAt: NOW.toISOString(),
      windowDays: 7,
      volume: 200,
      measured: true,
      bounce: { count: 10, rate: 0.05, level: 'review', limits: { alert: 0.025, review: 0.05, pause: 0.1 } },
      complaint: { count: 0, rate: 0, level: null, limits: { alert: 0.0005, review: 0.001, pause: 0.005 } }
    });
  });

  it('has no level under the volume floor', () => {
    mail(100);
    hardBounces(50);

    expect(daily().mail).toMatchObject({ volume: 150, measured: false, bounce: { count: 50, rate: 1 / 3, level: null } });
  });

  it('is null with no mail in the window', () => {
    mail(300, { sentAt: ago(8) });

    expect(daily().mail).toBeNull();
  });
});

describe('mail_rates', () => {
  it('is raised for a bounce rate at its alert level, with the rate and the alert limit', () => {
    mail(195);
    hardBounces(5);

    expect(callouts('mail_rates')).toEqual([{ code: 'mail_rates', value: 0.025, limit: 0.025, rate: 'bounce' }]);
  });

  it('raises nothing for a bounce rate under its alert level', () => {
    mail(196);
    hardBounces(4);

    expect(callouts('mail_rates')).toEqual([]);
  });

  it('is raised for a complaint rate at its alert level, and judges each rate on its own', () => {
    mail(1999);
    complaints(1);

    expect(callouts('mail_rates')).toEqual([{ code: 'mail_rates', value: 0.0005, limit: 0.0005, rate: 'complaint' }]);
  });

  it('raises nothing for a complaint rate just under its alert level', () => {
    mail(2000);
    complaints(1);

    expect(callouts('mail_rates')).toEqual([]);
  });

  it('raises nothing without measured rates, however high', () => {
    mail(100);
    hardBounces(99);

    expect(callouts('mail_rates')).toEqual([]);
  });
});

describe('the storage section', () => {
  it('has each disk of the newest measured day, with its used fraction and days until full', () => {
    disk('2026-10-01', 100, 1000, at('2026-10-01'), 'disk:retired');
    for (let back = 7; back >= 1; back -= 1) disk(ago(back).slice(0, 10), 900 - back * 10);
    disk('2026-12-04', 450, 500, at('2026-12-04', '07:00:00.000'), 'disk:app');

    expect(daily().storage).toEqual({
      readAt: at('2026-12-04', '07:00:00.000'),
      disks: [{ id: 'app', usedFraction: 0.9, daysUntilFull: null }]
    });
  });

  it('forecasts days until full from the stored history', () => {
    for (let back = 7; back >= 1; back -= 1) disk(ago(back).slice(0, 10), 900 - back * 10);

    expect(daily().storage.disks).toEqual([{ id: 'storage+data', usedFraction: 0.89, daysUntilFull: 10 }]);
  });

  it('reads neither the disks nor R2, so it works without the R2 keys', () => {
    vi.stubEnv('CLOUDFLARE_ANALYTICS_TOKEN', '');
    vi.stubEnv('R2_ACCOUNT_ID', '');
    const fail = async () => { throw new Error('read'); };
    setProbe({ statfs: fail, fetch: fail });
    disk(END, 400);

    try {
      expect(daily().storage.disks).toEqual([{ id: 'storage+data', usedFraction: 0.4, daysUntilFull: null }]);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe('disk_level', () => {
  it('is raised for a disk at the storage report’s first alert level, with the disk named', () => {
    disk(END, 800);

    expect(callouts('disk_level')).toEqual([{ code: 'disk_level', value: 0.8, limit: 0.8, disk: 'storage+data' }]);
  });

  it('raises nothing just under it', () => {
    disk(END, 799);

    expect(callouts('disk_level')).toEqual([]);
  });

  it('judges each disk on its own', () => {
    disk(END, 100);
    disk(END, 95, 100, at(END), 'disk:app');

    expect(callouts('disk_level').map((entry) => entry.disk)).toEqual(['app']);
  });
});

describe('the queues section', () => {
  it('counts targets with an open Report, Pending listings, and Pending updates', () => {
    const reported = world();
    report(reported);
    report(reported);
    report(world());
    world('pending');
    const updated = world();
    db.prepare("INSERT INTO pending_updates (world_id, submitted_at, queued_at) VALUES (?, ?, ?)").run(updated, ago(1), ago(1));

    expect(daily().queues).toEqual({ readAt: NOW.toISOString(), reportTargets: 2, pendingListings: 1, pendingUpdates: 1 });
  });
});

describe('bugs filed', () => {
  it('counts the bug reports and crash bug reports filed on each day', () => {
    seedFeedback({ category: 'crash', createdAt: at(END, '00:00:00.000') });
    seedFeedback({ category: 'editor', createdAt: at(END, '23:59:59.999') });
    seedFeedback({ type: 'suggestion', category: 'gameplay', createdAt: at(END) });
    seedFeedback({ category: 'crash', createdAt: at('2026-12-04', '00:00:00.000') });
    seedFeedback({ category: 'crash', createdAt: at(LAST_WEEK) });

    const summary = daily();

    expect(summary.end.bugsFiled).toEqual({ bugs: 2, crashes: 1 });
    expect(summary.weekBefore.bugsFiled).toEqual({ bugs: 1, crashes: 1 });
  });

  it('reads a day with none as zero', () => {
    expect(daily().end.bugsFiled).toEqual({ bugs: 0, crashes: 0 });
  });
});

describe('crash_reports', () => {
  it('is raised at two crash bugs filed on the end day', () => {
    seedFeedback({ category: 'crash', createdAt: at(END) });
    seedFeedback({ category: 'crash', createdAt: at(END) });

    expect(callouts('crash_reports')).toEqual([{ code: 'crash_reports', value: 2, limit: 2 }]);
  });

  it('raises nothing at one, whatever else was filed', () => {
    seedFeedback({ category: 'crash', createdAt: at(END) });
    seedFeedback({ category: 'ai', createdAt: at(END) });
    seedFeedback({ category: 'crash', createdAt: at('2026-12-02') });

    expect(callouts('crash_reports')).toEqual([]);
  });
});
