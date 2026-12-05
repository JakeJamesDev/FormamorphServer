const fs = require('fs');
const path = require('path');

const policyFile = (name) => path.join(__dirname, '..', 'assets', 'policies', name);

/** The authored texts, read from disk so the owner and a lawyer edit markdown rather than a string literal. */
const PRIVACY_BODY_FILE = policyFile('privacy-policy.md');
const AGREEMENT_BODY_FILE = policyFile('contributor-agreement.md');

/**
 * Read an authored text.
 *
 * Line endings are normalized because the repo checks out CRLF on Windows, and the stored body should not
 * depend on which machine wrote it. Opens no database, so a schema step may use it.
 *
 * @param {string} file - The markdown file to read
 * @returns {string} The body as it is stored
 */
const readBody = (file) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n').trim();

const readPrivacyBody = (file = PRIVACY_BODY_FILE) => readBody(file);
const readAgreementBody = () => readBody(AGREEMENT_BODY_FILE);

module.exports = { PRIVACY_BODY_FILE, readPrivacyBody, readAgreementBody };
