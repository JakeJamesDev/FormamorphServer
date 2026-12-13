import { describe, it, expect, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { scratchDir } from './context.js';

const require = createRequire(import.meta.url);
const { createHelpPackSync, fileStore, newestStableTag, startHelpPackSync } = require('../src/discordBot/helpPackSync');

/** A help pack as the app's build writes it, cut to the fields the sync reads. */
const pack = (version) => ({
  formatVersion: 1,
  appVersion: version,
  model: 'Xenova/all-MiniLM-L6-v2',
  dims: 384,
  systemPrompts: { answer: `answer prompt ${version}`, lookup: `lookup prompt ${version}` },
  changelog: [{ version, tagline: 'A release', markdown: '### Fixed\n- A thing' }],
  sections: [{ id: 'How-to-Play#start', page: 'How-to-Play', heading: 'Start', label: 'Start', trail: [], text: '# Start', wikiUrl: 'https://example.test/wiki/How-to-Play#start', vector: '' }]
});

/**
 * A fake GitHub API: `tags` lists the repo's tags, `packs` maps a tag to the pack it holds, `failing` makes
 * every call throw. It records each URL and its headers.
 */
const fakeGitHub = ({ tags = [], packs = {}, failing = false } = {}) => {
  const api = { tags, packs, failing, calls: [] };
  api.fetch = async (url, { headers }) => {
    api.calls.push({ url, headers });
    if (api.failing) throw new Error('network down');
    if (url.endsWith('/git/matching-refs/tags/v')) {
      return new Response(JSON.stringify(api.tags.map((tag) => ({ ref: `refs/tags/${tag}` }))), { status: 200 });
    }
    const ref = new URL(url).searchParams.get('ref');
    if (url.includes('/contents/src/lib/formaquestion/helpPack.json') && Object.hasOwn(api.packs, ref)) {
      return new Response(JSON.stringify(api.packs[ref]), { status: 200 });
    }
    return new Response('{"message":"Not Found"}', { status: 404 });
  };
  api.packFetches = () => api.calls.filter(({ url }) => url.includes('/contents/'));
  return api;
};

const syncWith = (github, { dir = scratchDir('fms-bot-pack-'), token = () => null } = {}) => {
  const lines = [];
  const sync = createHelpPackSync({ store: fileStore(dir, (line) => lines.push(line)), fetchImpl: github.fetch, token, log: (line) => lines.push(line) });
  return { sync, lines, dir };
};

describe('the newest stable tag', () => {
  it('is chosen by version order, not text order, and skips prereleases', () => {
    expect(newestStableTag(['v3.9.0', 'v3.11.0', 'v3.10.2'])).toBe('v3.11.0');
    expect(newestStableTag(['v3.9.0', 'v3.12.0-beta.1', 'v4.0.0-rc1'])).toBe('v3.9.0');
    expect(newestStableTag(['v3.9.10', 'v3.9.9'])).toBe('v3.9.10');
    expect(newestStableTag(['v4', 'latest', 'v3.9'])).toBeNull();
  });
});

describe('help pack sync', () => {
  it('loads the pack of the highest tag, read at that tag and never at main', async () => {
    const github = fakeGitHub({ tags: ['v3.9.0', 'v3.11.0', 'v3.12.0-beta'], packs: { 'v3.9.0': pack('3.9.0'), 'v3.11.0': pack('3.11.0') } });
    const { sync } = syncWith(github);

    expect(await sync.sync()).toEqual({ outcome: 'loaded', tag: 'v3.11.0' });
    expect(sync.current().tag).toBe('v3.11.0');
    expect(sync.current().pack.systemPrompts.answer).toBe('answer prompt 3.11.0');
    expect(github.packFetches().map(({ url }) => new URL(url).searchParams.get('ref'))).toEqual(['v3.11.0']);
  });

  it('does nothing when the newest tag is the one it has', async () => {
    const github = fakeGitHub({ tags: ['v3.9.0'], packs: { 'v3.9.0': pack('3.9.0') } });
    const { sync } = syncWith(github);
    await sync.sync();

    expect(await sync.sync()).toEqual({ outcome: 'unchanged', tag: 'v3.9.0' });
    expect(github.packFetches()).toHaveLength(1);
  });

  it('loads a new tag when one is pushed', async () => {
    const github = fakeGitHub({ tags: ['v3.9.0'], packs: { 'v3.9.0': pack('3.9.0') } });
    const { sync } = syncWith(github);
    await sync.sync();

    github.tags.push('v3.10.0');
    github.packs['v3.10.0'] = pack('3.10.0');

    expect(await sync.sync()).toEqual({ outcome: 'loaded', tag: 'v3.10.0' });
    expect(sync.current().pack.appVersion).toBe('3.10.0');
  });

  it('goes back to an older tag when the newest one is taken away', async () => {
    const github = fakeGitHub({ tags: ['v3.9.0', 'v3.10.0'], packs: { 'v3.9.0': pack('3.9.0'), 'v3.10.0': pack('3.10.0') } });
    const { sync } = syncWith(github);
    await sync.sync();
    github.tags.pop();

    expect(await sync.sync()).toEqual({ outcome: 'loaded', tag: 'v3.9.0' });
    expect(sync.current().pack.appVersion).toBe('3.9.0');
  });

  it('announces each sync once its pack is the current one, a failed sync too', async () => {
    const github = fakeGitHub({ tags: ['v3.9.0'], packs: { 'v3.9.0': pack('3.9.0') } });
    const { sync } = syncWith(github);
    const seen = [];
    const stop = startHelpPackSync(sync, { onSync: () => seen.push(sync.current()?.tag), intervalMs: 5 });
    await vi.waitFor(() => expect(seen.length).toBeGreaterThan(1));
    github.failing = true;
    const before = seen.length;
    await vi.waitFor(() => expect(seen.length).toBeGreaterThan(before + 1));
    stop();

    expect(new Set(seen)).toEqual(new Set(['v3.9.0']));
  });

  it('keeps the last pack when the tag list or the pack fails, and retries the tag next time', async () => {
    const github = fakeGitHub({ tags: ['v3.9.0'], packs: { 'v3.9.0': pack('3.9.0') } });
    const { sync, lines } = syncWith(github);
    await sync.sync();

    github.failing = true;
    expect((await sync.sync()).outcome).toBe('failed');
    expect(sync.current().tag).toBe('v3.9.0');

    github.failing = false;
    github.tags.push('v3.10.0');
    expect((await sync.sync()).outcome).toBe('failed'); // the tag has no pack yet
    expect(sync.current().tag).toBe('v3.9.0');
    expect(lines.at(-1)).toContain('Keeping v3.9.0');

    github.packs['v3.10.0'] = pack('3.10.0');
    expect(await sync.sync()).toEqual({ outcome: 'loaded', tag: 'v3.10.0' });
  });

  it('refuses a pack that is not the tag’s or not its format', async () => {
    const github = fakeGitHub({ tags: ['v3.9.0'], packs: { 'v3.9.0': pack('3.8.0') } });
    const { sync } = syncWith(github);

    expect(await sync.sync()).toMatchObject({ outcome: 'failed', error: expect.stringContaining('does not match v3.9.0') });

    github.packs['v3.9.0'] = { ...pack('3.9.0'), formatVersion: 2 };
    expect(await sync.sync()).toMatchObject({ outcome: 'failed', error: expect.stringContaining('formatVersion 2') });
    expect(sync.ready()).toBe(false);
  });

  it('is not ready on first boot until a sync succeeds', async () => {
    const github = fakeGitHub({ tags: ['v3.9.0'] });
    const { sync, lines } = syncWith(github);

    expect(sync.ready()).toBe(false);
    expect(sync.current()).toBeNull();
    await sync.sync();
    expect(sync.ready()).toBe(false);
    expect(lines.at(-1)).toContain('No pack loaded');

    github.packs['v3.9.0'] = pack('3.9.0');
    await sync.sync();
    expect(sync.ready()).toBe(true);
  });

  it('is ready after a restart from the pack it stored, without GitHub', async () => {
    const github = fakeGitHub({ tags: ['v3.9.0'], packs: { 'v3.9.0': pack('3.9.0') } });
    const { dir } = syncWith(github);
    await syncWith(github, { dir }).sync.sync();

    const offline = fakeGitHub({ failing: true });
    const { sync: restarted } = syncWith(offline, { dir });

    expect(restarted.ready()).toBe(true);
    expect(restarted.current().tag).toBe('v3.9.0');
    await restarted.sync();
    expect(restarted.current().tag).toBe('v3.9.0');
  });

  it('sends the GitHub token from the setting when one is set', async () => {
    const github = fakeGitHub({ tags: ['v3.9.0'], packs: { 'v3.9.0': pack('3.9.0') } });
    let token = null;
    const { sync } = syncWith(github, { token: () => token });
    await sync.sync();
    expect(github.calls[0].headers.Authorization).toBeUndefined();

    token = 'github_pat_test';
    github.tags.push('v3.10.0');
    await sync.sync();
    expect(github.calls.at(-1).headers.Authorization).toBe('Bearer github_pat_test');
  });

  it('runs one sync at a time', async () => {
    const github = fakeGitHub({ tags: ['v3.9.0'], packs: { 'v3.9.0': pack('3.9.0') } });
    const { sync } = syncWith(github);

    const [first, second] = await Promise.all([sync.sync(), sync.sync()]);
    expect(first).toBe(second);
    expect(github.packFetches()).toHaveLength(1);
  });

  it('starts from nothing when the stored copy is damaged, and syncs again', async () => {
    const dir = scratchDir('fms-bot-pack-');
    fs.writeFileSync(path.join(dir, 'help-pack.json'), '{"tag":"v3.9.0","pack":');
    const github = fakeGitHub({ tags: ['v3.9.0'], packs: { 'v3.9.0': pack('3.9.0') } });
    const { sync, lines } = syncWith(github, { dir });

    expect(sync.ready()).toBe(false);
    expect(lines[0]).toContain('stored copy cannot be used');
    expect(await sync.sync()).toEqual({ outcome: 'loaded', tag: 'v3.9.0' });
    expect(syncWith(fakeGitHub({ failing: true }), { dir }).sync.ready()).toBe(true);
  });

  it('syncs at start and then every interval until stopped', async () => {
    vi.useFakeTimers();
    try {
      const helpPack = { sync: vi.fn(async () => ({ outcome: 'unchanged' })) };
      const onSync = vi.fn();
      const stop = startHelpPackSync(helpPack, { onSync, intervalMs: 1000 });
      expect(helpPack.sync).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(2500);
      expect(helpPack.sync).toHaveBeenCalledTimes(3);
      expect(onSync).toHaveBeenCalledTimes(3);
      stop();
      await vi.advanceTimersByTimeAsync(5000);
      expect(helpPack.sync).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });
});
