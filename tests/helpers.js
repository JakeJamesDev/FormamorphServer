import { createRequire } from 'module';
import { app, request, db } from './context.js';

const require = createRequire(import.meta.url);
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { v4: uuidv4 } = require('uuid');

// bcrypt's cheapest cost. A compare reads the cost from the hash, so sign-in works and costs ~1 ms, not ~60 ms.
const FIXTURE_HASH_COST = 4;

/**
 * Enter one world per row in a running contest, close it, and announce that podium through the route.
 *
 * @param {Object} event - A running contest
 * @param {Array<Object>} rows - `{ place, world, author }`, in the order a shared place reads
 */
export async function announceContest(event, rows) {
  const placements = [];

  for (const [index, { place, world, author }] of rows.entries()) {
    const published = await request(app).post('/api/worlds')
      .set(authHeader(createUser({ username: author })))
      .send(worldPayload({ name: world, contestEventId: event.id }));
    const worldId = published.body.data.id;
    // Publish time orders a shared place, and two publishes can land in one millisecond.
    db.prepare('UPDATE worlds SET created_at = ? WHERE id = ?').run(new Date(index).toISOString(), worldId);
    placements.push({ place, worldId });
  }

  db.prepare('UPDATE events SET ends_at = ? WHERE id = ?').run(new Date(Date.now() - 60000).toISOString(), event.id);
  const judge = createUser({ username: `judge-${uuidv4().slice(0, 8)}`, accountType: 'admin' });
  const announced = await request(app).put(`/api/events/${event.id}/results`)
    .set(authHeader(judge)).send({ placements });
  if (announced.status !== 200) throw new Error(`Announce answered ${announced.status}: ${announced.body.error}`);
}

/**
 * Load a module again, as a new process would, and keep the database it shares.
 *
 * @param {string} path - The module, relative to this folder
 * @returns {*} The module's new exports
 */
export function freshRequire(path) {
  delete require.cache[require.resolve(path)];
  return require(path);
}

/**
 * Seed a user straight into the database rather than through `POST /auth/register`: that route is rate
 * limited to 20 attempts per window and supertest sends every request from one IP, so registering per
 * test would eventually 429 and make the suite flaky. Register/login are covered directly in auth.test.js.
 */
export function createUser({ username = `user-${uuidv4().slice(0, 8)}`, password = 'password123', accountType = 'normal', email = null, status = 'normal', createdAt = null, renameRequired = false } = {}) {
  const id = uuidv4();
  // `created_at` is left to CURRENT_TIMESTAMP unless a test needs to place the signup relative to
  // something else — broadcast visibility turns on whether the account predates the message.
  if (createdAt) {
    db.prepare('INSERT INTO users (id, username, password, account_type, email, status, username_rename_required, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, username, bcrypt.hashSync(password, FIXTURE_HASH_COST), accountType, email, status, Number(renameRequired), createdAt);
  } else {
    db.prepare('INSERT INTO users (id, username, password, account_type, email, status, username_rename_required) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, username, bcrypt.hashSync(password, FIXTURE_HASH_COST), accountType, email, status, Number(renameRequired));
  }
  return { id, username, password, accountType, email, status };
}

/**
 * Seed `count` users in one transaction, sharing a pre-computed hash. `createUser` runs bcrypt at cost 10
 * (~40ms each), so seeding enough rows to push past a page ceiling times the test out. These users exist to
 * be listed, never to log in — use `createUser` for anyone who authenticates.
 *
 * @param {number} count - How many users to insert
 * @param {string} [prefix] - Username prefix; names are zero-padded so listing order is readable
 * @returns {Array<Object>} The seeded `{ id, username }` rows
 */
export function seedUsers(count, prefix = 'seeded') {
  const hash = bcrypt.hashSync('password123', FIXTURE_HASH_COST);
  const insert = db.prepare('INSERT INTO users (id, username, password, account_type) VALUES (?, ?, ?, ?)');
  const rows = [];
  db.transaction(() => {
    for (let i = 0; i < count; i++) {
      const id = uuidv4();
      const username = `${prefix}-${String(i).padStart(3, '0')}`;
      insert.run(id, username, hash, 'normal');
      rows.push({ id, username });
    }
  })();
  return rows;
}

/**
 * Seed one like per user on a listing, straight into the table. For pushing a liker list past its cap:
 * the like route would need a request per row, and the global rate limit is 1000 per file.
 *
 * Like times are one second apart in array order, so the last user given is the newest liker.
 *
 * @param {string} worldId - The listing
 * @param {Array<Object>} users - `{ id }` rows, oldest like first
 */
export function seedLikes(worldId, users) {
  const insert = db.prepare('INSERT INTO world_likes (world_id, user_id, created_at) VALUES (?, ?, ?)');
  const base = Date.now() - users.length * 1000;
  db.transaction(() => {
    users.forEach((user, i) => insert.run(worldId, user.id, new Date(base + i * 1000).toISOString()));
  })();
}

/**
 * Seed one Feedback thread straight into the table, at the times given, with `replies` comments.
 *
 * @param {Object} fields - Thread columns; `reporter` is a seeded user
 * @returns {{ id: string, number: number }} The stored thread
 */
export function seedFeedback({
  type = 'bug', reporter = null, title = 'A thread', body = 'What happened', category = 'other', status = 'open',
  diagnostics = {}, createdAt = new Date().toISOString(), updatedAt = createdAt, replies = 0
} = {}) {
  const id = uuidv4();
  const { number } = db.prepare('SELECT COALESCE(MAX(number), 0) + 1 AS number FROM feedback').get();
  db.prepare(`
    INSERT INTO feedback (id, number, type, reporter_id, title, category, body, status, diagnostics, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, number, type, reporter?.id ?? null, title, category, body, status, JSON.stringify(diagnostics), createdAt, updatedAt);
  for (let index = 0; index < replies; index += 1) {
    db.prepare('INSERT INTO feedback_comments (id, feedback_id, author_id, body, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(uuidv4(), id, reporter?.id ?? null, `Reply ${index + 1}`, updatedAt);
  }
  return { id, number };
}

/**
 * Seed `count` settled Formamorph AI calls. Name `turn_id` to put them on one turn; each is its own by default.
 *
 * @param {Object} [fields] - `hosted_usage` columns
 */
export function seedHostedCalls(fields = {}, count = 1) {
  const insert = db.prepare(`
    INSERT INTO hosted_usage
      (subject, user_id, turn_id, tier, estimated_prompt_tokens, cost_micros, started_at, status, failure, first_token_ms, client_version)
    VALUES (@subject, @user_id, @turn_id, @tier, 1, @cost_micros, @started_at, @status, @failure, @first_token_ms, @client_version)
  `);
  db.transaction(() => {
    for (let index = 0; index < count; index += 1) {
      insert.run({
        subject: 'subject-a', user_id: null, turn_id: uuidv4(), tier: 'supporter', cost_micros: 100,
        started_at: new Date().toISOString(), status: 'ok', failure: null, first_token_ms: null, client_version: null, ...fields
      });
    }
  })();
}

/** Seed `count` active Installs on one UTC day. */
export function seedInstalls(day, count) {
  const insert = db.prepare("INSERT INTO active_install_days (day, hash, platform, version) VALUES (?, ?, 'windows', '3.10.0')");
  db.transaction(() => {
    for (let index = 0; index < count; index += 1) insert.run(day, uuidv4());
  })();
}

/**
 * A bearer header for a seeded user, signed with the same secret `protect` verifies against.
 *
 * The session generation is read at call time rather than captured, because suspending or demoting an
 * account bumps it — a header minted before the act is meant to stop working, and a test that carries on
 * afterwards wants the session the user would have from signing in again. For a deliberately stale one,
 * sign `{ id, tv }` directly.
 */
export function authHeader(user) {
  const row = db.prepare('SELECT token_version FROM users WHERE id = ?').get(user.id);
  const tv = row ? row.token_version || 0 : 0;

  return { Authorization: `Bearer ${jwt.sign({ id: user.id, tv }, process.env.JWT_SECRET)}` };
}

/**
 * Send a request from a named address, exactly as a request through Caddy arrives with one.
 *
 * For a test that needs two requests in one place, or one request somewhere else: the address is what
 * the rate limiters key on and what an Anonymous Like's hash is taken from.
 */
export const fromAddress = (address, req) => req.set('X-Forwarded-For', address);

/**
 * Give a request an address of its own.
 *
 * The credential routes share one limiter of twenty attempts per address, and supertest sends every
 * request from the same one. Without this, a file with thirty logins in it is testing the rate limiter
 * rather than whatever it meant to test.
 */
let caller = 0;
export const fromItsOwnAddress = (req) => fromAddress(`203.0.113.${(caller += 1) % 250}`, req);

/** The formats a current client reads; a request without them is answered as the oldest shipped client. */
export const CURRENT_FORMATS = 'world=14,entity=12,dictionary=3,prompt=2,mascot=2';

/** A request as a current client sends it, with its formats header. */
export const asCurrent = (req) => req.set('X-Formamorph-Formats', CURRENT_FORMATS);

/** Smallest valid PNG data-URI: `saveThumbnail` requires a real base64 image of an allowed type. */
export const TINY_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

/** A valid `POST /api/worlds` body; override any field per test. */
export function worldPayload(overrides = {}) {
  const name = overrides.name ?? 'Test World';
  return {
    name,
    description: 'A world for testing',
    thumbnail: TINY_PNG,
    contentData: { worldOverview: { name }, stats: [], locations: [], entities: [], traits: [], statUpdates: [] },
    ...overrides,
  };
}
