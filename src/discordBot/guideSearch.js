/**
 * Guide search over the help pack: keyword ranking, vector ranking, and their merge.
 *
 * The pack's section vectors are built by the app with the same model the bot embeds queries with, so the
 * vector ranking finds the sections Formaquestion finds.
 */

const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'can', 'do', 'does', 'for', 'from', 'how', 'i', 'in', 'is',
  'it', 'me', 'my', 'of', 'on', 'or', 'so', 'that', 'the', 'this', 'to', 'what', 'when', 'where', 'which',
  'why', 'with', 'you', 'your', 'am', 'here', 'there', 'these', 'those', 'get', 'im', 'its', 'any', 'some',
  'help', 'please', 'hi', 'hey', 'thanks', 'just', 'keep', 'keeps', 'want', 'need'
]);

/** A word, a number, or a version such as 3.11.0. */
const WORD = /[\p{L}\p{N}]+(?:\.\p{N}+)*/gu;

/** How much a query word in the section's own heading outweighs one body hit. */
const HEADING_WEIGHT = 4;
/** How much a query word in a heading above the section counts. */
const TRAIL_WEIGHT = 1;
const BM25_K1 = 1.2;
const BM25_B = 0.75;
/** Reciprocal rank fusion's constant, as the app uses. */
const FUSION_K = 60;
/** How many entries a search returns by default: the answer request's top hits and each tool search. */
const GUIDE_HITS = 5;
/** The least similarity to the query a section needs to rank by vector; the app's guide floor. */
const VECTOR_FLOOR = 0.37;

/** A word cut to a rough stem, so "saves", "saved" and "saving" meet. */
const stem = (word) => {
  if (word.length <= 4 || /\d/.test(word)) return word;
  for (const suffix of ['ing', 'ed', 'es', 's']) {
    if (word.endsWith(suffix) && word.length - suffix.length >= 3) return word.slice(0, -suffix.length);
  }
  return word;
};

/** A text's search terms: lowercase stems, stop words and markdown link targets dropped. */
const terms = (text) => (String(text).replace(/\]\([^)]*\)/g, ']').toLowerCase().match(WORD) ?? [])
  .filter((word) => !STOP_WORDS.has(word))
  .map(stem);

const counts = (list) => {
  const map = new Map();
  for (const term of list) map.set(term, (map.get(term) ?? 0) + 1);
  return map;
};

/** A pack vector: base64 of little-endian float32 values. */
const decodeVector = (base64) => {
  const bytes = Buffer.from(base64, 'base64');
  const copy = new Uint8Array(bytes);
  return new Float32Array(copy.buffer, 0, copy.byteLength / 4);
};

const dot = (a, b) => {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
};

/** The page of the release notes' entries. Not a wiki page section: it has no link. */
const RELEASE_NOTES_PAGE = 'Changelog';
/** The most characters of one release-notes entry; a longer group splits at its top-level bullets. */
const RELEASE_NOTE_LIMIT = 6000;

const slug = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '');

/** Text cut into pieces of about `limit` characters, at lines that start a bullet. */
const splitAtBullets = (text, limit) => {
  const pieces = [];
  let piece = '';
  for (const line of text.split('\n')) {
    if (piece.length + line.length + 1 > limit && piece && /^\s*- /.test(line)) {
      pieces.push(piece.trimEnd());
      piece = '';
    }
    piece += `${line}\n`;
  }
  if (piece.trim()) pieces.push(piece.trimEnd());

  return pieces;
};

/**
 * The pack's release notes as searchable entries: one per `####` group of each release, under its `###`
 * heading. Each release's id is `Changelog#<version>`; its groups add `-<group>` and, when split, `-part-N`.
 *
 * @param {Object} pack - A help pack
 * @returns {Object[]} Entries shaped like pack sections, with a `version` and no `wikiUrl`
 */
const releaseNoteEntries = (pack) => (pack.changelog ?? []).flatMap(({ version, tagline, markdown }) => {
  const groups = [];
  let major = '';
  for (const block of String(markdown).split(/\n(?=#{3,4} )/)) {
    const heading = /^(#{3,4}) (.*)/.exec(block);
    if (heading?.[1] === '###') major = heading[2].trim();
    if (!heading || heading[1] === '###') {
      if (block.replace(/^###.*\n?/, '').trim()) groups.push({ name: major || 'Notes', text: block });
      continue;
    }
    groups.push({ name: `${major} ${heading[2]}`.trim(), text: block });
  }

  return groups.flatMap(({ name, text }) => {
    const base = `${RELEASE_NOTES_PAGE}#${version}-${slug(name)}`;
    const pieces = splitAtBullets(text, RELEASE_NOTE_LIMIT);

    return pieces.map((piece, at) => ({
      id: at === 0 ? base : `${base}-part-${at + 1}`,
      page: RELEASE_NOTES_PAGE,
      version,
      heading: `${version} ${name}`,
      label: `${version} ${name}${pieces.length > 1 ? ` (Part ${at + 1})` : ''}`,
      trail: [`${version}: ${tagline}`],
      text: piece
    }));
  });
});

/** Ids merged by reciprocal rank fusion: an id scores 1 / (k + rank) in each list that holds it. */
const mergeRanks = (lists) => {
  const scores = new Map();
  for (const list of lists) list.forEach((id, at) => scores.set(id, (scores.get(id) ?? 0) + 1 / (FUSION_K + at + 1)));

  return [...scores.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);
};

/** The wiki's address up to and with `/wiki/`, from the pack's section links, or null. */
const wikiBaseOf = (sections) => {
  const url = sections.find((section) => typeof section.wikiUrl === 'string')?.wikiUrl ?? '';
  const at = url.indexOf('/wiki/');

  return at > 0 ? url.slice(0, at + '/wiki/'.length) : null;
};

/**
 * Build the search index of one pack.
 *
 * @param {Object} pack - A help pack
 * @returns {{ model: string, wikiBase: string|null, get: Function, ids: Function, resolve: Function,
 *   release: Function, keyword: Function, semantic: Function, search: Function }}
 */
const createGuideIndex = (pack) => {
  const releaseNotes = releaseNoteEntries(pack);
  const sections = [...pack.sections, ...releaseNotes];
  const byId = new Map(sections.map((section) => [section.id, section]));
  const isGuide = (id) => byId.get(id)?.page !== RELEASE_NOTES_PAGE;
  const anchor = (id) => id.toLowerCase().replace(/^.*#/, '');
  const rows = sections.map((section) => {
    const heading = new Set(terms(section.heading ?? ''));
    const trail = new Set(terms((section.trail ?? []).join(' ')));
    const body = counts(terms(section.text ?? ''));
    let length = 0;
    for (const n of body.values()) length += n;
    const vector = typeof section.vector === 'string' ? decodeVector(section.vector) : null;

    return { section, heading, trail, body, length, vector: vector?.length === pack.dims ? vector : null };
  });
  const averageLength = rows.reduce((sum, row) => sum + row.length, 0) / Math.max(rows.length, 1);
  const documentFrequency = new Map();
  for (const row of rows) {
    for (const term of new Set([...row.body.keys(), ...row.heading, ...row.trail])) {
      documentFrequency.set(term, (documentFrequency.get(term) ?? 0) + 1);
    }
  }
  const idf = (term) => {
    const df = documentFrequency.get(term) ?? 0;
    return Math.log(1 + (rows.length - df + 0.5) / (df + 0.5));
  };

  /** Section ids by keyword score, best first. A section that holds more of the query's words ranks higher. */
  const keyword = (query, limit) => {
    const wanted = [...new Set(terms(query))];
    if (wanted.length === 0) return [];
    const scored = rows.map((row) => {
      let score = 0;
      let matched = 0;
      for (const term of wanted) {
        const tf = row.body.get(term) ?? 0;
        const bodyScore = tf === 0 ? 0 : (tf * (BM25_K1 + 1)) / (tf + BM25_K1 * (1 - BM25_B + BM25_B * (row.length / averageLength)));
        const best = Math.max(bodyScore, row.heading.has(term) ? HEADING_WEIGHT : 0, row.trail.has(term) ? TRAIL_WEIGHT : 0);
        if (best > 0) matched++;
        score += idf(term) * best;
      }

      return { id: row.section.id, score: score * (matched / wanted.length) ** 2 };
    });

    return scored.filter((hit) => hit.score > 0).sort((a, b) => b.score - a.score).slice(0, limit).map((hit) => hit.id);
  };

  /** Section ids by similarity to a normalized query vector, best first, at or over the floor. */
  const semantic = (vector, limit) => {
    if (!vector || vector.length !== pack.dims) return [];

    return rows
      .filter((row) => row.vector)
      .map((row) => ({ id: row.section.id, score: dot(vector, row.vector) }))
      .filter((hit) => hit.score >= VECTOR_FLOOR)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map((hit) => hit.id);
  };

  return {
    model: pack.model,
    wikiBase: wikiBaseOf(pack.sections),
    /** The section or release-notes entry with this id, or null. */
    get: (id) => byId.get(id) ?? null,
    /** Every id, guide sections first. */
    ids: () => [...byId.keys()],
    /**
     * The ids a model's written id stands for: itself, a release's entries for `Changelog#<version>`, or the
     * one entry whose anchor it names. Empty when nothing, or more than one entry, fits.
     */
    resolve: (written) => {
      const id = String(written).trim();
      if (byId.has(id)) return [id];
      const release = /^changelog#v?(\d+\.\d+\.\d+)$/i.exec(id);
      if (release) return releaseNotes.filter((entry) => entry.version === release[1]).map((entry) => entry.id);
      const matches = [...byId.keys()].filter((known) => anchor(known) === anchor(id));

      return matches.length === 1 ? matches : [];
    },
    keyword,
    semantic,
    /**
     * The top entries for a query: the keyword and vector rankings merged.
     *
     * @param {string} query
     * @param {Object} [options]
     * @param {Float32Array|null} [options.vector] - The query's vector; keyword only without it
     * @param {number} [options.limit]
     * @param {Set<string>} [options.skip] - Ids to leave out
     * @param {boolean} [options.releaseNotes] - Whether release-notes entries may rank; guide sections only when false
     * @returns {Object[]} Entries, best first
     */
    search: (query, { vector = null, limit = GUIDE_HITS, skip = new Set(), releaseNotes: withNotes = false } = {}) => {
      const depth = limit + skip.size + 20;
      const ids = mergeRanks([keyword(query, depth), semantic(vector, depth)])
        .filter((id) => !skip.has(id) && (withNotes || isGuide(id)));

      return ids.slice(0, limit).map((id) => byId.get(id));
    }
  };
};

const indexes = new WeakMap();

/** The search index of a pack, built once per pack. */
const guideIndexOf = (pack) => {
  let index = indexes.get(pack);
  if (!index) indexes.set(pack, (index = createGuideIndex(pack)));

  return index;
};

module.exports = { GUIDE_HITS, VECTOR_FLOOR, dot, releaseNoteEntries, createGuideIndex, guideIndexOf, decodeVector };
