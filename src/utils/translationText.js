const crypto = require('crypto');

/** Rules for a correction's text. The server is the one place they run. */

const TEXT_MAX = 2000;
const NOTE_MAX = 500;

// i18next interpolation (`{{name}}`, `{{- name}}`, `{{date, datetime}}`) and Trans tags (`<guide>`, `</guide>`, `<br/>`).
const PLACEHOLDER = /\{\{[^{}]*\}\}|<\/?[A-Za-z0-9_-]+\s*\/?>/g;

/** Trimmed and NFC-normalized, the form every stored and compared text takes. */
const normalized = (text) => text.trim().normalize('NFC');

/** The placeholders of a text, in order, each once. */
const placeholdersOf = (text) => [...new Set(text.match(PLACEHOLDER) || [])];

const isCount = (placeholder) => /^\{\{\s*-?\s*count\s*(,[^}]*)?\}\}$/.test(placeholder);

/** The cardinal plural forms a language needs, as i18next picks them at runtime. */
const formsOf = (language) => new Intl.PluralRules(language).resolvedOptions().pluralCategories;

const PLURAL_ORDER = ['zero', 'one', 'two', 'few', 'many', 'other'];
const inPluralOrder = (forms) => Object.fromEntries(Object.keys(forms)
  .sort((a, b) => PLURAL_ORDER.indexOf(a) - PLURAL_ORDER.indexOf(b)).map((form) => [form, forms[form]]));

/** Every text of an entry: its text, or each plural form. */
const textsOf = (entry) => ('forms' in entry ? Object.values(entry.forms) : [entry.text]);

/** The hash of an English entry (`{text}` or `{forms}`, forms in CLDR order) that a correction records. */
const englishHash = (entry) => {
  const source = 'forms' in entry ? JSON.stringify(inPluralOrder(entry.forms)) : entry.text;
  return crypto.createHash('sha256').update(source).digest('hex').slice(0, 16);
};

/** Whether two entries hold the same text, form for form. */
const sameValue = (a, b) => {
  if (!a || !b || ('forms' in a) !== ('forms' in b)) return false;
  if (!('forms' in a)) return normalized(a.text) === normalized(b.text);
  const keys = Object.keys(a.forms);
  return keys.length === Object.keys(b.forms).length
    && keys.every((form) => typeof b.forms[form] === 'string' && normalized(a.forms[form]) === normalized(b.forms[form]));
};

const TOO_LONG = { code: 'CORRECTION_TOO_LONG', error: `The text can be at most ${TEXT_MAX} characters.`, params: { count: TEXT_MAX } };

const PLACEHOLDER_MISSING = (placeholder) => ({
  code: 'CORRECTION_PLACEHOLDER_MISSING',
  error: `The text must keep ${placeholder} from the English text.`,
  params: { placeholder }
});
const FORM_PLACEHOLDER_MISSING = (placeholder, form) => ({
  code: 'CORRECTION_FORM_PLACEHOLDER_MISSING',
  error: `The "${form}" form must keep ${placeholder} from the English text.`,
  params: { placeholder, form }
});

/**
 * Read a correction's proposed text against its string.
 *
 * @param {Object} body - The request body: `text` for a plain string, `forms` for a plural one
 * @param {Object} english - The English entry, `{text}` or `{forms}`
 * @param {string} language - The language the correction is for
 * @returns {{value: Object}|{refusal: Object}} The normalized value, or the coded refusal
 */
const readProposed = (body, english, language) => {
  if (!('forms' in english)) {
    if (typeof body.text !== 'string' || !normalized(body.text)) {
      return { refusal: { code: 'CORRECTION_TEXT_REQUIRED', error: 'Write the corrected text.', params: {} } };
    }
    const text = normalized(body.text);
    if (text.length > TEXT_MAX) return { refusal: TOO_LONG };
    const missing = placeholdersOf(english.text).find((placeholder) => !text.includes(placeholder));
    if (missing) return { refusal: PLACEHOLDER_MISSING(missing) };
    return { value: { text } };
  }

  const sent = body.forms;
  if (sent === null || typeof sent !== 'object' || Array.isArray(sent)) {
    return { refusal: { code: 'CORRECTION_FORMS_REQUIRED', error: 'Write the text for each plural form.', params: {} } };
  }
  const needed = formsOf(language);
  const unknown = Object.keys(sent).find((form) => !needed.includes(form));
  if (unknown) {
    return { refusal: { code: 'CORRECTION_UNKNOWN_FORM', error: `This language has no "${unknown}" form.`, params: { form: unknown } } };
  }
  const forms = {};
  for (const form of needed) {
    if (typeof sent[form] !== 'string' || !normalized(sent[form])) {
      return { refusal: { code: 'CORRECTION_FORM_MISSING', error: `Write the "${form}" form.`, params: { form } } };
    }
    forms[form] = normalized(sent[form]);
    if (forms[form].length > TEXT_MAX) return { refusal: TOO_LONG };
  }

  // Every English placeholder in every form, except a count that only the `other` form must keep.
  const required = placeholdersOf(textsOf(english).join('\n'));
  for (const form of needed) {
    const missing = required.find((placeholder) => (form === 'other' || !isCount(placeholder)) && !forms[form].includes(placeholder));
    if (missing) return { refusal: FORM_PLACEHOLDER_MISSING(missing, form) };
  }
  return { value: { forms } };
};

/**
 * Read a correction's note.
 *
 * @returns {{note: string|null}|{refusal: Object}}
 */
const readNote = (note) => {
  if (note === undefined || note === null) return { note: null };
  if (typeof note !== 'string') return { refusal: { code: 'CORRECTION_NOTE_INVALID', error: 'The note must be text.', params: {} } };
  const text = normalized(note);
  if (text.length > NOTE_MAX) {
    return { refusal: { code: 'CORRECTION_NOTE_TOO_LONG', error: `The note can be at most ${NOTE_MAX} characters.`, params: { count: NOTE_MAX } } };
  }
  return { note: text || null };
};

module.exports = { TEXT_MAX, NOTE_MAX, normalized, textsOf, englishHash, sameValue, readProposed, readNote };
