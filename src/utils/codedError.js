const { validationResult } = require('express-validator');

/** An error a client can translate. The convention is in `docs-internal/server.md`, under "Coded errors". */

const CODE = /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$/;

const isValue = (value) => typeof value === 'string' || Number.isFinite(value);

const isFlat = (params) => params !== null && typeof params === 'object' && !Array.isArray(params)
  && Object.values(params).every(isValue);

/**
 * @param {Object} fields
 * @param {string} fields.code - `UPPER_SNAKE`, and fixed once released
 * @param {string} fields.error - The English sentence
 * @param {Object<string, string|number>} [fields.params] - Every dynamic value in the sentence, by name
 * @returns {{code: string, error: string, params: Object<string, string|number>}}
 * @throws {Error} For a malformed field, so a new error cannot skip the code
 */
const codedError = ({ code, error, params = {} }) => {
  if (typeof code !== 'string' || !CODE.test(code)) {
    throw new Error(`A coded error needs an UPPER_SNAKE code, not ${code}`);
  }
  if (typeof error !== 'string' || !error) throw new Error(`The coded error ${code} needs an English sentence`);
  if (!isFlat(params)) throw new Error(`The coded error ${code} takes params of strings and numbers only`);

  return { code, error, params };
};

/** Answer a request with a coded error. */
const sendCodedError = (res, status, fields) => res.status(status).json({ success: false, ...codedError(fields) });

/** The message of a validation rule that carries a code. `refuseInvalid` must answer for its route. */
const codedRule = (fields) => codedError(fields);

const itemOf = (item) => {
  if (!item.msg?.code) return item;
  const { code, error, params } = item.msg;
  return { ...item, msg: error, code, params };
};

/**
 * Answer 400 when a route's validation rules failed.
 *
 * @returns {boolean} Whether the request was answered
 */
const refuseInvalid = (req, res) => {
  const result = validationResult(req);
  if (result.isEmpty()) return false;

  res.status(400).json({ success: false, errors: result.array().map(itemOf) });
  return true;
};

module.exports = { codedError, sendCodedError, codedRule, refuseInvalid };
