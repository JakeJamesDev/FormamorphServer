import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'module';
import { app, request, db } from './context.js';
import { createUser, authHeader, fromItsOwnAddress } from './helpers.js';

/** The shipped German catalog (no test roots): a German account or request gets the German mail. */

const require = createRequire(import.meta.url);
const { setMailTransport, resetMailTransport, captureTransport } = require('../src/utils/mail');

const GERMAN_SUBJECT = 'Bestätige deine E-Mail-Adresse bei Formamorph';
const ENGLISH_SUBJECT = 'Verify your Formamorph email address';

let mail;
let named = 0;

beforeEach(() => {
  mail = captureTransport();
  setMailTransport(mail);
});

afterEach(() => {
  resetMailTransport();
  db.exec('DELETE FROM account_tokens');
});

/** A signed-in account with an address asks for its verification mail, from a request in `header`. */
const resendFrom = async (accountLanguage, header) => {
  const user = createUser({ username: `de-mail-${(named += 1)}` });
  db.prepare('UPDATE users SET email = ?, language = ? WHERE id = ?')
    .run(`${user.username}@example.test`, accountLanguage, user.id);
  const req = request(app).post('/api/auth/resend-verification').set(authHeader(user));
  await fromItsOwnAddress(header ? req.set('Accept-Language', header) : req);
  return mail.messages[0];
};

describe('German verification mail', () => {
  it('reaches an account whose language is de', async () => {
    const sent = await resendFrom('de', 'en');

    expect(sent.subject).toBe(GERMAN_SUBJECT);
    expect(sent.text).toContain('Der Link funktioniert nur einmal.');
    expect(sent.html).toContain('>Meine E-Mail-Adresse bestätigen</a>');
  });

  it('reaches an account with no language and an Austrian German request', async () => {
    const sent = await resendFrom(null, 'de-AT,de;q=0.9');

    expect(sent.subject).toBe(GERMAN_SUBJECT);
  });

  it('stays English with no German language anywhere', async () => {
    const sent = await resendFrom(null, 'en-US');

    expect(sent.subject).toBe(ENGLISH_SUBJECT);
  });
});
