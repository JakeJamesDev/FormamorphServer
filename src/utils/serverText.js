const fs = require('fs');
const path = require('path');
const { isLanguageTag } = require('../config/languageTag');

/**
 * The server's own text catalog: `locales/<language>/server.json`, in the client catalog's shape.
 *
 * Keys are dotted paths into the nested JSON. `{{name}}` takes a value; a `count` value picks a plural
 * form (`key_one`, `key_few`, `key_other`) by the language's plural rules, then the plain key. A key the
 * language lacks falls back to English.
 */

const NAMESPACE = 'server';
const ENGLISH = 'en';
const DEFAULT_ROOTS = [path.resolve(__dirname, '../../locales')];

let roots = DEFAULT_ROOTS;
let catalogs = null;

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Earlier roots win per key, so a test root can add keys beside the real catalog. */
const mergeUnder = (target, source) => {
  for (const [key, value] of Object.entries(source)) {
    if (isObject(value) && isObject(target[key])) mergeUnder(target[key], value);
    else if (!(key in target)) target[key] = value;
  }
  return target;
};

const load = () => {
  const loaded = {};
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    for (const language of fs.readdirSync(root)) {
      const file = path.join(root, language, `${NAMESPACE}.json`);
      if (!fs.existsSync(file)) continue;
      loaded[language] = mergeUnder(loaded[language] || {}, JSON.parse(fs.readFileSync(file, 'utf8')));
    }
  }
  if (!loaded[ENGLISH]) throw new Error(`No English ${NAMESPACE} catalog under ${roots.join(', ')}`);
  return loaded;
};

const catalog = () => {
  catalogs = catalogs || load();
  return catalogs;
};

/** Read the catalog from other roots, earlier first. Tests only. */
const setCatalogRoots = (replacement) => { roots = replacement; catalogs = null; };

/** Read the real catalog again. */
const resetCatalogRoots = () => { roots = DEFAULT_ROOTS; catalogs = null; };

/** The catalog language a tag reaches: itself, then its base language, or null. */
const catalogLanguage = (tag) => {
  if (!isLanguageTag(tag)) return null;
  const languages = catalog();
  if (languages[tag]) return tag;
  const base = tag.split('-')[0];
  return languages[base] ? base : null;
};

/** `ru-ru` → `ru-RU`, so a header in any case meets the Device Language shape. */
const normalizedTag = (raw) => {
  const [base, region, ...rest] = raw.split('-');
  if (rest.length) return null;
  return region ? `${base.toLowerCase()}-${region.toUpperCase()}` : base.toLowerCase();
};

/**
 * The request's language: the first well-formed tag of its Accept-Language header.
 *
 * @param {Object} req - An Express request
 * @returns {string|null} A language tag, or null
 */
const requestLanguage = (req) => {
  const header = req?.headers?.['accept-language'];
  if (typeof header !== 'string') return null;

  const tags = header.split(',').map((part) => normalizedTag(part.split(';')[0].trim()));

  return tags.find(isLanguageTag) || null;
};

/**
 * The catalog language a reader gets: their account language, then the request language, then English.
 *
 * @param {{ account?: string|null, request?: string|null }} tags - The two candidate tags
 * @returns {string} A catalog language
 */
const pickLanguage = ({ account, request }) => catalogLanguage(account) || catalogLanguage(request) || ENGLISH;

/**
 * The language for a reader of this request.
 *
 * @param {Object} req - An Express request, signed in
 * @returns {string} A catalog language
 */
const readerLanguage = (req) => pickLanguage({ account: req.user?.language, request: requestLanguage(req) });

const find = (language, key) => key.split('.')
  .reduce((node, part) => (isObject(node) ? node[part] : undefined), catalog()[language]);

const lookup = (language, key, count) => {
  if (typeof count === 'number') {
    const form = find(language, `${key}_${new Intl.PluralRules(language).select(count)}`);
    if (typeof form === 'string') return form;
  }
  const plain = find(language, key);
  return typeof plain === 'string' ? plain : undefined;
};

/**
 * One catalog string in a language, with its values filled in.
 *
 * @param {string} language - A catalog language
 * @param {string} key - Dotted path in the `server` namespace
 * @param {Object} [values] - `{{name}}` values; `count` also picks the plural form
 * @returns {string} The text
 * @throws {Error} When English lacks the key too
 */
const text = (language, key, values = {}) => {
  const template = lookup(language, key, values.count) ?? lookup(ENGLISH, key, values.count);
  if (template === undefined) throw new Error(`No ${NAMESPACE} text ${key}`);

  return template.replace(/{{\s*(\w+)\s*}}/g, (match, name) => (name in values ? String(values[name]) : match));
};

module.exports = {
  text,
  pickLanguage,
  readerLanguage,
  requestLanguage,
  setCatalogRoots,
  resetCatalogRoots,
  DEFAULT_ROOTS,
  ENGLISH
};
