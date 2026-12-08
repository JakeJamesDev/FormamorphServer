import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'module';
import { app, request, db } from './context.js';
import { createUser, authHeader, fromItsOwnAddress } from './helpers.js';

/** The shipped Spanish catalog (no test roots): a Spanish account or request gets the Spanish mail. */

const require = createRequire(import.meta.url);
const { setMailTransport, resetMailTransport, captureTransport } = require('../src/utils/mail');

const SPANISH_SUBJECT = 'Verifica tu correo de Formamorph';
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
  const user = createUser({ username: `es-mail-${(named += 1)}` });
  db.prepare('UPDATE users SET email = ?, language = ? WHERE id = ?')
    .run(`${user.username}@example.test`, accountLanguage, user.id);
  const req = request(app).post('/api/auth/resend-verification').set(authHeader(user));
  await fromItsOwnAddress(header ? req.set('Accept-Language', header) : req);
  return mail.messages[0];
};

describe('Spanish verification mail', () => {
  it('reaches an account whose language is es', async () => {
    const sent = await resendFrom('es', 'en');

    expect(sent.subject).toBe(SPANISH_SUBJECT);
    expect(sent.text).toContain('El enlace funciona una sola vez.');
    expect(sent.html).toContain('>Verificar mi correo</a>');
  });

  it('reaches an account with no language and a Mexican Spanish request', async () => {
    const sent = await resendFrom(null, 'es-MX,es;q=0.9');

    expect(sent.subject).toBe(SPANISH_SUBJECT);
  });

  it('stays English with no Spanish language anywhere', async () => {
    const sent = await resendFrom(null, 'en-US');

    expect(sent.subject).toBe(ENGLISH_SUBJECT);
  });
});
