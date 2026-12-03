/**
 * The format a listing's content needs: its stamped `format`, else what its shape uses.
 *
 * A port of the client's detectors (`worldFormat.ts`, `componentFormat.ts`, `smallKindFormat.ts`) for the
 * formats up to the last frozen release, 3.9.0. Only those can arrive unstamped, because only shipped clients
 * publish without a stamp. The client's fixtures, copied under `tests/fixtures/content-formats`, hold it to
 * the same answers.
 */

const isRecord = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

const USER_MACRO = /\{\{\s*user\s*\}\}/i;
const CHAR_MACRO = /\{\{\s*char\s*\}\}/i;
const CODE_KEYS = new Set(['code', 'beforeCode']);

/** One walk of a raw tree: every object with the key that holds it, every Condition, all code, the macros. */
const readShape = (raw) => {
  const shape = {
    objects: [], conditions: [], code: [], userMacro: false, charMacro: false,
    overview: isRecord(raw.worldOverview) ? raw.worldOverview : {}
  };
  const stack = [['', raw]];
  while (stack.length) {
    const [key, value] = stack.pop();
    if (typeof value === 'string') {
      if (CODE_KEYS.has(key)) shape.code.push(value);
      else if (!value.startsWith('data:')) {
        if (!shape.userMacro && USER_MACRO.test(value)) shape.userMacro = true;
        if (!shape.charMacro && CHAR_MACRO.test(value)) shape.charMacro = true;
      }
    } else if (Array.isArray(value)) {
      for (const item of value) {
        if (key === 'all' && isRecord(item)) shape.conditions.push(item);
        stack.push([key, item]);
      }
    } else if (isRecord(value)) {
      shape.objects.push({ key, value });
      for (const [k, v] of Object.entries(value)) stack.push([k, v]);
    }
  }
  return shape;
};

const someObject = (shape, test) => shape.objects.some(({ key, value }) => test(value, key));
const someCondition = (shape, test) => shape.conditions.some(test);
const conditionKind = (...kinds) => (shape) => someCondition(shape, (c) => kinds.includes(c.kind));
const COMMENTS = /\/\*[\s\S]*?\*\/|\/\/[^\n]*/g;
const someCode = (pattern) => (shape) => shape.code.some((text) => pattern.test(text.replace(COMMENTS, '')));
const listOf = (record, key) => (Array.isArray(record[key]) ? record[key] : []);
const PLACEHOLDER_KEYS = new Set(['placeholders', 'sharedPlaceholders']);
const nonEmpty = (v) => Array.isArray(v) && v.length > 0;

/** Every world format, oldest first, with the first release that reads it and its signals by name. */
const WORLD_FORMATS = [
  { format: 1, release: '2.17.0', signals: {} },
  {
    format: 2,
    release: '2.19.0',
    signals: {
      'stat code on the by-name sandbox': someCode(/\bself\b|\bstats\s*\[\s*['"`]|\bstats\.(?!find\b|filter\b|map\b|forEach\b|some\b|every\b|reduce\b|length\b)[A-Za-z_$]|\bplaceholders\b|\btraits\b/)
    }
  },
  {
    format: 3,
    release: '3.0.0',
    signals: {
      'Openings list': (s) => nonEmpty(s.overview.openings) || someObject(s, (o, key) => key === 'entities' && nonEmpty(o.openings)),
      'Player Name macro': (s) => s.userMacro
    }
  },
  {
    format: 4,
    release: '3.1.0',
    signals: {
      'Connection legs': (s) => someObject(s, (o, key) => key === 'connections' && (typeof o.a === 'string' || typeof o.b === 'string' || 'aToB' in o || 'bToA' in o)),
      'persona setting split': (s) => s.overview.allowedPersonas === 'world' || 'startPersona' in s.overview,
      'trait pick counts': (s) => someObject(s, (o, key) => key === 'traitGroups' && ('maxPicks' in o || 'minPicks' in o)),
      Blueprints: (s) => someObject(s, (o, key) => ((key === 'traitGroups' || key === 'placeholderGroups') && o.system === 'blueprints') || (PLACEHOLDER_KEYS.has(key) && typeof o.blueprintId === 'string')),
      'Character Name macro': (s) => s.charMacro
    }
  },
  { format: 5, release: '3.2.0', signals: { 'stat code routes': someCode(/\b(clock|entities|dictionaries|persona)\s*[.[]/) } },
  {
    format: 6,
    release: '3.2.3',
    signals: { 'requirement rows': (s) => someObject(s, (o) => listOf(o, 'requires').some((row) => isRecord(row) && Array.isArray(row.all) && !('kind' in row))) }
  },
  {
    format: 7,
    release: '3.3.0',
    signals: {
      'entity gallery objects': (s) => someObject(s, (o, key) => key === 'entities' && listOf(o, 'images').some(isRecord)),
      'Condition owner key': (s) => someCondition(s, (c) => 'owner' in c),
      'stat Condition': conditionKind('stat'),
      'Blueprints stats': (s) => someObject(s, (o, key) => key === 'statGroups' && o.system === 'blueprints')
    }
  },
  {
    format: 8,
    release: '3.3.1',
    signals: {
      'stat scripts': (s) => someObject(s, (o, key) => key === 'stats' && Array.isArray(o.scripts)),
      'stat link scripts': (s) => someObject(s, (o, key) => key === 'statLinks' && isRecord(o.overrides) && Object.values(o.overrides).some((side) => isRecord(side) && 'scripts' in side))
    }
  },
  { format: 9, release: '3.4.0', signals: { 'script API names': someCode(/\bmemories\s*\.|\.diary\s*\(|\bplayer\s*\.\s*input\b/) } },
  {
    format: 10,
    release: '3.5.0',
    signals: {
      'time Condition': conditionKind('time'),
      'location galleries': (s) => someObject(s, (o, key) => key === 'locations' && nonEmpty(o.images)),
      'Avatar store': (s) => 'vrmStore' in s.overview || 'legacyVrmFallback' in s.overview || someObject(s, (o, key) => key === 'entities' && 'vrmPick' in o)
    }
  },
  {
    format: 11,
    release: '3.6.0',
    signals: { 'item Condition': (s) => someCondition(s, (c) => c.kind === 'item' && (c.status === 'owned' || c.status === 'equipped')) }
  },
  {
    format: 12,
    release: '3.7.0',
    signals: {
      'stat binding objects': (s) => someObject(s, (o) => listOf(o, 'morphBindings').some(isRecord)),
      'entity kinds': (s) => someObject(s, (o, key) => key === 'entities' && (o.kind === 'generic' || o.kind === 'unique' || Array.isArray(o.starts)))
    }
  },
  {
    format: 13,
    release: '3.8.0',
    signals: {
      'Media List links': (s) => someObject(s, (o) => typeof o.mediaId === 'string'),
      Routines: (s) => someObject(s, (o, key) => key === 'entities' && nonEmpty(o.routines)),
      'option Condition': conditionKind('option'),
      'script API renames': someCode(/\bmemories\s*\.\s*append\b|\bitems\s*(?:\.\s*[A-Za-z_$][\w$]*|\[[^\]]*\])\s*\.\s*instances\b/)
    }
  },
  {
    format: 14,
    release: '3.9.0',
    signals: {
      'weather and opening Conditions': conditionKind('weather', 'opening'),
      'Not on a time Condition': (s) => someCondition(s, (c) => c.kind === 'time' && c.not === true),
      'Layered Images and masks': (s) => {
        const list = s.overview.mediaList;
        const entries = isRecord(list) ? Object.values(list) : [];
        return entries.some((e) => isRecord(e) && (e.kind === 'layered' || e.kind === 'mask')) || someObject(s, (o, key) => key === 'images' && 'layered' in o);
      }
    }
  },
  // Always stamped, so it needs no signals: gated clients publish it.
  { format: 15, release: '3.10.0', signals: {} }
];

/** The world signal `name` of world format `format`; throws when there is none, so a typo cannot drop it. */
const worldSignal = (format, name) => {
  const signal = WORLD_FORMATS.find((entry) => entry.format === format)?.signals[name];
  if (!signal) throw new Error(`World format ${format} has no signal "${name}".`);
  return signal;
};

/** Entity formats as `[world format, signal name]` lists, as the client's `ENTITY_FORMATS`. */
const ENTITY_FORMATS = [
  { format: 1, release: '2.17.0', signals: [] },
  { format: 2, release: '3.0.0', signals: [[3, 'Openings list'], [3, 'Player Name macro']] },
  { format: 3, release: '3.1.0', signals: [[4, 'Blueprints'], [4, 'Character Name macro']] },
  { format: 4, release: '3.2.3', signals: [[6, 'requirement rows']] },
  { format: 5, release: '3.3.0', signals: [[7, 'entity gallery objects'], [7, 'Condition owner key'], [7, 'stat Condition']] },
  { format: 6, release: '3.3.1', signals: [[8, 'stat scripts'], [8, 'stat link scripts']] },
  { format: 7, release: '3.4.0', signals: [[9, 'script API names']] },
  { format: 8, release: '3.5.0', signals: [[10, 'time Condition'], [10, 'Avatar store']] },
  { format: 9, release: '3.6.0', signals: [[11, 'item Condition']] },
  { format: 10, release: '3.7.0', signals: [[12, 'stat binding objects'], [12, 'entity kinds']] },
  { format: 11, release: '3.8.0', signals: [[13, 'Media List links'], [13, 'Routines'], [13, 'option Condition'], [13, 'script API renames']] },
  { format: 12, release: '3.9.0', signals: [[14, 'weather and opening Conditions'], [14, 'Not on a time Condition'], [14, 'Layered Images and masks']] },
  { format: 13, release: '3.10.0', signals: [] }
];

/** Dictionary formats, as the client's `DICTIONARY_FORMATS`. */
const DICTIONARY_FORMATS = [
  { format: 1, release: '2.17.0', signals: [] },
  { format: 2, release: '3.0.0', signals: [[3, 'Player Name macro']] },
  { format: 3, release: '3.1.0', signals: [[4, 'Blueprints'], [4, 'Character Name macro']] }
];

/** The lowest format whose signals `shape` holds, highest first; format 1 has none. */
const lowestFormat = (entries, shape) => {
  for (let i = entries.length - 1; i > 0; i--) {
    if (entries[i].tests.some((test) => test(shape))) return entries[i].format;
  }
  return 1;
};

const worldEntries = WORLD_FORMATS.map((entry) => ({ format: entry.format, tests: Object.values(entry.signals) }));
const componentEntries = (formats) => formats.map((entry) => ({
  format: entry.format,
  tests: entry.signals.map(([format, name]) => worldSignal(format, name))
}));
const entityEntries = componentEntries(ENTITY_FORMATS);
const dictionaryEntries = componentEntries(DICTIONARY_FORMATS);

/** An entity card's gallery fields read as the record's own, so one set of signals covers both. */
const asEntityRecord = (raw) => {
  if (!Array.isArray(raw.extraImages) && !isRecord(raw.primaryLayered)) return raw;
  const primary = isRecord(raw.primaryLayered) ? [{ layered: raw.primaryLayered }] : [];
  const extras = Array.isArray(raw.extraImages) ? raw.extraImages : [];
  return { ...raw, images: [...primary, ...extras] };
};

const detectWorldFormat = (raw) => (isRecord(raw) ? lowestFormat(worldEntries, readShape(raw)) : 1);
const detectEntityFormat = (raw) => (isRecord(raw) ? lowestFormat(entityEntries, readShape({ entities: [asEntityRecord(raw)] })) : 1);
const detectDictionaryFormat = (raw) => (isRecord(raw) ? lowestFormat(dictionaryEntries, readShape({ dictionaries: [raw] })) : 1);

/** A stamped format, when the content holds a usable one: a whole number of at least 1. */
const stampedFormat = (raw) => {
  const value = isRecord(raw) ? raw.format : undefined;
  return Number.isInteger(value) && value >= 1 ? value : undefined;
};

/** The field a released prompt preset or mascot card counts its shape in. */
const releasedFormat = (field) => (raw) => (isRecord(raw) ? stampedFormat({ format: raw[field] }) ?? 1 : 1);

/** Per listing kind, the detector for unstamped content. Avatars have none: a VRM is an external format. */
const DETECTORS = {
  world: detectWorldFormat,
  entity: detectEntityFormat,
  dictionary: detectDictionaryFormat,
  prompt: releasedFormat('formatVersion'),
  mascot: releasedFormat('version')
};

/** Per kind, each format's first release, for copy only. Prompt presets and mascot cards have none known. */
const FORMAT_RELEASES = {
  world: new Map(WORLD_FORMATS.map((entry) => [entry.format, entry.release])),
  entity: new Map(ENTITY_FORMATS.map((entry) => [entry.format, entry.release])),
  dictionary: new Map(DICTIONARY_FORMATS.map((entry) => [entry.format, entry.release]))
};

/**
 * The format a listing of `kind` holding `content` needs, or null for a kind with no formats.
 *
 * @param {string} kind - A listing kind
 * @param {*} content - The published content
 * @returns {number|null}
 */
const formatOf = (kind, content) => {
  const detect = DETECTORS[kind];
  if (!detect) return null;
  return stampedFormat(content) ?? detect(content);
};

/** The first release that reads `format` of `kind`, or the empty string when it is not known. */
const formatRelease = (kind, format) => FORMAT_RELEASES[kind]?.get(format) || '';

module.exports = {
  GATED_KINDS: Object.keys(DETECTORS),
  formatOf,
  formatRelease
};
