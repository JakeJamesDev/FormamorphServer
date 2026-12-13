const fs = require('fs');
const path = require('path');
const { APP_REPO, HELP_PACK_PATH, HELP_PACK_FORMAT, SYNC_INTERVAL_MS } = require('../config/discordBot');

const GITHUB_API = 'https://api.github.com';
const FETCH_TIMEOUT_MS = 60 * 1000;

/** A stable release tag. A `-` suffix marks a prerelease, which the bot never loads. */
const STABLE_TAG = /^v(\d+)\.(\d+)\.(\d+)$/;

/**
 * The highest stable tag by version order, or null.
 *
 * @param {string[]} names - Tag names, such as `v3.11.0`
 * @returns {string|null}
 */
const newestStableTag = (names) => {
  const versions = names
    .map((name) => ({ name, match: STABLE_TAG.exec(name) }))
    .filter(({ match }) => match)
    .map(({ name, match }) => ({ name, parts: match.slice(1).map(Number) }));
  const compare = (a, b) => a.parts[0] - b.parts[0] || a.parts[1] - b.parts[1] || a.parts[2] - b.parts[2];

  return versions.sort(compare).at(-1)?.name ?? null;
};

/**
 * Why a fetched pack cannot be used for a tag, or null.
 *
 * @param {*} pack - The parsed file
 * @param {string} tag - The tag it was read at
 * @returns {string|null}
 */
const helpPackProblem = (pack, tag) => {
  if (!pack || typeof pack !== 'object') return 'the pack is not an object';
  if (pack.formatVersion !== HELP_PACK_FORMAT) return `formatVersion ${pack.formatVersion} is not ${HELP_PACK_FORMAT}`;
  if (`v${pack.appVersion}` !== tag) return `appVersion ${pack.appVersion} does not match ${tag}`;
  if (typeof pack.systemPrompts?.answer !== 'string' || typeof pack.systemPrompts?.lookup !== 'string') {
    return 'systemPrompts lacks answer or lookup';
  }
  if (!Array.isArray(pack.sections) || pack.sections.length === 0) return 'the pack has no sections';
  if (!Array.isArray(pack.changelog)) return 'the pack has no changelog';

  return null;
};

/**
 * The last good pack on disk, so a restart is ready without GitHub.
 *
 * @param {string} dir - The bot's directory
 * @param {Function} [log] - Receives a line when the stored file cannot be read
 * @returns {{ read: Function, write: Function }}
 */
const fileStore = (dir, log = console.error) => {
  const file = path.join(dir, 'help-pack.json');

  return {
    read: () => {
      if (!fs.existsSync(file)) return null;
      try {
        const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
        const problem = helpPackProblem(stored?.pack, stored?.tag);
        if (problem) throw new Error(problem);

        return stored;
      } catch (error) {
        log(`Help pack: the stored copy cannot be used (${error.message}).`);
        return null;
      }
    },
    write: (stored) => {
      fs.mkdirSync(dir, { recursive: true });
      const partial = `${file}.partial`;
      fs.writeFileSync(partial, JSON.stringify(stored));
      fs.renameSync(partial, file);
    }
  };
};

/**
 * The help pack the bot answers from, and the sync that keeps it at the newest stable tag.
 *
 * A failed sync keeps the last good pack. The tag is recorded only with a pack that loaded, so a tag whose
 * pack failed is tried again at the next sync.
 *
 * @param {Object} options
 * @param {{ read: Function, write: Function }} options.store - Where the last good pack is kept
 * @param {Function} [options.fetchImpl] - A `fetch`
 * @param {Function} [options.token] - Returns the GitHub token, or null; read per sync
 * @param {Function} [options.log] - Receives one line per sync outcome
 */
const createHelpPackSync = ({ store, fetchImpl = fetch, token = () => null, log = console.log }) => {
  let current = store.read();
  let running = null;

  const request = async (url, accept) => {
    const headers = {
      Accept: accept,
      'User-Agent': 'formamorph-discord-bot',
      'X-GitHub-Api-Version': '2022-11-28'
    };
    const secret = token();
    if (secret) headers.Authorization = `Bearer ${secret}`;
    const response = await fetchImpl(url, { headers, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!response.ok) throw new Error(`GitHub answered ${response.status} for ${url}`);

    return response;
  };

  const run = async () => {
    try {
      const refs = await (await request(`${GITHUB_API}/repos/${APP_REPO}/git/matching-refs/tags/v`, 'application/vnd.github+json')).json();
      const tag = newestStableTag(Array.isArray(refs) ? refs.map((ref) => String(ref.ref).replace(/^refs\/tags\//, '')) : []);
      if (!tag) throw new Error('no stable v<major>.<minor>.<patch> tag');
      if (current && current.tag === tag) return { outcome: 'unchanged', tag };

      const url = `${GITHUB_API}/repos/${APP_REPO}/contents/${HELP_PACK_PATH}?ref=${encodeURIComponent(tag)}`;
      const pack = await (await request(url, 'application/vnd.github.raw+json')).json();
      const problem = helpPackProblem(pack, tag);
      if (problem) throw new Error(`the pack at ${tag} cannot be used: ${problem}`);

      store.write({ tag, pack });
      current = { tag, pack };
      log(`Help pack: loaded ${tag}, ${pack.sections.length} sections.`);

      return { outcome: 'loaded', tag };
    } catch (error) {
      log(`Help pack: sync failed (${error.message}). ${current ? `Keeping ${current.tag}.` : 'No pack loaded.'}`);

      return { outcome: 'failed', error: error.message };
    }
  };

  return {
    /** Look for a newer tag and load its pack. One sync runs at a time. */
    sync: () => {
      running ||= run().finally(() => { running = null; });
      return running;
    },
    /** The loaded `{ tag, pack }`, or null before the first good sync. */
    current: () => current,
    /** Whether a pack is loaded. The bot answers nothing until it is. */
    ready: () => current !== null
  };
};

/**
 * Sync now, then every hour.
 *
 * @param {ReturnType<typeof createHelpPackSync>} helpPack
 * @param {Object} [options]
 * @param {Function} [options.onSync] - Called after each sync, whatever its outcome
 * @param {number} [options.intervalMs]
 * @returns {Function} Stops the hourly sync
 */
const startHelpPackSync = (helpPack, { onSync = () => {}, intervalMs = SYNC_INTERVAL_MS } = {}) => {
  const sync = () => { void helpPack.sync().then(onSync); };
  sync();
  const timer = setInterval(sync, intervalMs);

  return () => clearInterval(timer);
};

module.exports = { newestStableTag, fileStore, createHelpPackSync, startHelpPackSync };
