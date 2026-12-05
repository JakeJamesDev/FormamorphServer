/** Reads a catalog snapshot upload: `{ release, languages: { <language>: { <namespace>: { <key>: entry } } } }`. */

const RELEASE_MAX = 100;
const NAME_MAX = 200;
const STATES = ['draft', 'reviewed', 'needs-review'];
const PLURAL_FORMS = ['zero', 'one', 'two', 'few', 'many', 'other'];

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isName = (name) => typeof name === 'string' && name.length > 0 && name.length <= NAME_MAX && name !== '__proto__';

const isLanguage = (code) => {
  if (!/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(code)) return false;
  try {
    Intl.getCanonicalLocales(code);
    return true;
  } catch {
    return false;
  }
};

/** An entry as stored: `{text}` or `{forms}`, or null when the shape is wrong. */
const valueOf = (entry) => {
  if (typeof entry.text === 'string' && !('forms' in entry)) return { text: entry.text };
  if (!('text' in entry) && isObject(entry.forms)) {
    const forms = Object.entries(entry.forms);
    if (forms.length && forms.every(([form, text]) => PLURAL_FORMS.includes(form) && typeof text === 'string')) {
      return { forms: entry.forms };
    }
  }
  return null;
};

/**
 * @param {Object} body - The request body
 * @returns {{value: {release: string, languages: Object}}|{path: string}} The snapshot, or where it broke
 */
const readSnapshot = (body) => {
  if (!isObject(body)) return { path: '' };
  if (typeof body.release !== 'string' || !body.release.trim() || body.release.length > RELEASE_MAX) return { path: 'release' };
  if (!isObject(body.languages) || !isObject(body.languages.en)) return { path: 'languages.en' };

  const languages = {};
  for (const [language, namespaces] of Object.entries(body.languages)) {
    const at = `languages.${language}`;
    if (!isLanguage(language) || !isObject(namespaces)) return { path: at };
    languages[language] = {};
    for (const [namespace, keys] of Object.entries(namespaces)) {
      if (!isName(namespace) || !isObject(keys)) return { path: `${at}.${namespace}` };
      languages[language][namespace] = {};
      for (const [key, entry] of Object.entries(keys)) {
        const path = `${at}.${namespace}.${key}`;
        const value = isName(key) && isObject(entry) ? valueOf(entry) : null;
        if (!value) return { path };
        if (language === 'en' ? 'state' in entry : !STATES.includes(entry.state)) return { path: `${path}.state` };
        if (language !== 'en' && !(Object.hasOwn(body.languages.en, namespace) && Object.hasOwn(body.languages.en[namespace], key))) return { path };
        languages[language][namespace][key] = { value, state: language === 'en' ? null : entry.state };
      }
    }
  }
  return { value: { release: body.release.trim(), languages } };
};

module.exports = { readSnapshot };
