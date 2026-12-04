import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';
import express from 'express';
import supertest from 'supertest';
import { app, request } from './context.js';
import { createUser, authHeader, fromItsOwnAddress } from './helpers.js';

const require = createRequire(import.meta.url);
const { sendCodedError, codedRule } = require('../src/utils/codedError');
const { PASSWORD_MIN_LENGTH } = require('../src/config/password');

/** What a client receives from a route that answers through the helper with `fields`. */
const answerWith = (fields) => {
  const probe = express();
  probe.get('/', (req, res) => sendCodedError(res, 418, fields));
  probe.use((err, req, res, next) => res.status(500).json({ thrown: err.message }));

  return supertest(probe).get('/');
};

const VALID = { code: 'SAMPLE_REFUSED', error: 'No more than 3 samples', params: { count: 3 } };

describe('sendCodedError', () => {
  it('sends the sentence, the code and the values', async () => {
    const res = await answerWith(VALID);

    expect(res.status).toBe(418);
    expect(res.body).toEqual({ success: false, ...VALID });
  });

  it('sends an empty params object for a sentence with no value', async () => {
    const res = await answerWith({ code: 'SAMPLE_REFUSED', error: 'No samples' });

    expect(res.body.params).toEqual({});
  });

  it.each([
    ['no code', { code: undefined }],
    ['a lowercase code', { code: 'sample_refused' }],
    ['a trailing underscore', { code: 'SAMPLE_' }],
    ['no sentence', { error: '' }],
    ['a nested value', { params: { limits: { count: 3 } } }],
    ['a list value', { params: { names: ['a'] } }],
    ['a missing value', { params: { count: undefined } }],
    ['a number that is not finite', { params: { count: NaN } }],
    ['a params list', { params: [3] }]
  ])('refuses %s', async (label, change) => {
    const res = await answerWith({ ...VALID, ...change });

    expect(res.status).toBe(500);
    expect(res.body.thrown).toMatch(/coded error/i);
  });

  it('refuses a validation rule without a code when the route is built', () => {
    expect(() => codedRule({ error: 'No samples' })).toThrow(/coded error/i);
  });
});

describe('the proof error: a short new password', () => {
  it('answers with the sentence released clients read, a code and its value', async () => {
    const user = createUser({ username: 'coded-change' });

    const res = await fromItsOwnAddress(
      request(app).post('/api/auth/change-password')
        .set(authHeader(user))
        .send({ currentPassword: user.password, newPassword: 'abc' })
    );

    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      success: false,
      error: 'New password must be at least 6 characters long',
      code: 'NEW_PASSWORD_TOO_SHORT',
      params: { count: PASSWORD_MIN_LENGTH }
    });
    expect(res.body.error).toContain(` ${res.body.params.count} `);
  });
});

describe('the proof validation rule: a short password at registration', () => {
  const register = (body) => fromItsOwnAddress(request(app).post('/api/auth/register').send(body));

  it('puts the code and its value on the item and keeps the message', async () => {
    const res = await register({ username: 'coded-register', password: 'abc' });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      success: false,
      errors: [{
        type: 'field',
        value: 'abc',
        msg: 'Password must be at least 6 characters long',
        path: 'password',
        location: 'body',
        code: 'PASSWORD_TOO_SHORT',
        params: { count: PASSWORD_MIN_LENGTH }
      }]
    });
    expect(res.body.errors[0].msg).toContain(` ${res.body.errors[0].params.count} `);
  });

  it('leaves an item without a code as it was', async () => {
    const res = await register({ username: '', password: 'abc' });

    expect(res.body.errors[0]).toEqual({
      type: 'field', value: '', msg: 'Username is required', path: 'username', location: 'body'
    });
    expect(res.body.errors[1].code).toBe('PASSWORD_TOO_SHORT');
  });
});
