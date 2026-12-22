import { vi } from 'vitest';
import { createRequire } from 'module';
import { app, request, db, Event } from './context.js';
import { createUser, authHeader, announceContest, fromItsOwnAddress } from './helpers.js';

const require = createRequire(import.meta.url);
const { sweepDeletions } = require('../src/utils/sweepDeletions');
const { GRACE_PERIOD_DAYS } = require('../src/config/accountDeletion');
const { DAY_MS } = require('../src/config/time');

/**
 * What a winner's account goes through: an announced Contest, a rename and an Erasure, each by its real entry point.
 * Also what a reader's inbox and the log show afterwards.
 */

const at = (offsetMinutes) => new Date(Date.now() + offsetMinutes * 60000).toISOString();

const answered = ({ status, body }) => {
  if (status !== 200) throw new Error(`Answered ${status}: ${body.error}`);
};

/** An account that `announceContest` made, with the default password of `createUser`. */
export const account = (username) => ({
  ...db.prepare('SELECT * FROM users WHERE username = ?').get(username), password: 'password123'
});

/** Announce a Contest through the route. Rows are `[place, Listing name, username]`. */
export const announce = async (...rows) => {
  const event = Event.create({
    type: 'contest', title: 'Autumn Ruins', bannerText: 'Banner', body: 'Body', startsAt: at(-60), endsAt: at(60)
  });
  await announceContest(event, rows.map(([place, world, author]) => ({ place, world, author })));
  return event;
};

/** Save a Contest's Podium again, as an admin. Placements are `{ place, worldId }`. */
export const editPodium = (event, placements) => request(app).put(`/api/events/${event.id}/placements`)
  .set(authHeader(createUser({ accountType: 'admin' }))).send({ placements });

/** Flag the account and send its rename. Hands back the response. */
export const sendRename = (user, username) => {
  db.prepare('UPDATE users SET username_rename_required = 1 WHERE id = ?').run(user.id);
  return fromItsOwnAddress(request(app).post('/api/auth/username').set(authHeader(user)).send({ username }));
};

export const rename = async (user, username) => answered(await sendRename(user, username));

/** Ask for the deletion through the route, and let the grace period pass. The next sweep erases the account. */
export const makeDue = async (user, deleteContent = false) => {
  answered(await fromItsOwnAddress(
    request(app).post('/api/auth/delete-account').set(authHeader(user)).send({ password: user.password, deleteContent })
  ));
  db.prepare('UPDATE users SET deletion_requested_at = ? WHERE id = ?')
    .run(new Date(Date.now() - (GRACE_PERIOD_DAYS + 1) * DAY_MS).toISOString(), user.id);
};

export const erase = async (user, deleteContent = false) => {
  await makeDue(user, deleteContent);
  const erased = await sweepDeletions();
  if (erased !== 1) throw new Error(`The sweep erased ${erased} accounts`);
};

/** The Notices one reader gets, in the given language or in English. */
export const inbox = async (user, language) => {
  const read = request(app).get('/api/messages').set(authHeader(user));
  return (await (language ? read.set('Accept-Language', language) : read)).body.data;
};

/** Catch the warnings that the server logs. */
export const warnings = () => vi.spyOn(console, 'warn').mockImplementation(() => {});

/** The lines a spy caught, each as one string. */
export const lines = (spy) => spy.mock.calls.map((call) => call.join(' '));
