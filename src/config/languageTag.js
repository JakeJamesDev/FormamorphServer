/** A language code with an optional region: `fr`, `pt-BR`, `es-419`. At most 7 characters. */
const LANGUAGE_TAG = /^[a-z]{2,3}(-[A-Z]{2}|-[0-9]{3})?$/;

/** Whether a value is a language tag in that shape. */
const isLanguageTag = (value) => typeof value === 'string' && LANGUAGE_TAG.test(value);

module.exports = { isLanguageTag };
