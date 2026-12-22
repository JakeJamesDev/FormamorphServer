import { describe, it, expect, vi } from 'vitest';
import { createRequire } from 'module';
import { migrate } from './context.js';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');
const { PLACEHOLDER_ID, PLACEHOLDER_USERNAME } = require('../src/config/accountDeletion');

/**
 * The step that links each Place on a Podium to its author's account. A wrong link, or a Place left without
 * one after a rollback, leaves an erased name on a public Podium.
 */

const NOW = '2026-12-22T00:00:00.000Z';

/** The Podium table as every release before the step has it. */
const OLD_PLACEMENTS = `
  CREATE TABLE event_placements (
    event_id TEXT NOT NULL,
    place INTEGER NOT NULL CHECK (place IN (1, 2, 3)),
    position INTEGER NOT NULL DEFAULT 0,
    world_id TEXT,
    world_name TEXT NOT NULL,
    author_name TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (event_id, place, position),
    UNIQUE (event_id, world_id),
    FOREIGN KEY (event_id) REFERENCES events (id) ON DELETE CASCADE,
    FOREIGN KEY (world_id) REFERENCES worlds (id) ON DELETE SET NULL
  );
  CREATE INDEX idx_event_placements_world ON event_placements(world_id);
`;

const addUser = (database, id, username) =>
  database.prepare("INSERT INTO users (id, username, password) VALUES (?, ?, 'x')").run(id, username);

const addListing = (database, id, authorId) => database.prepare(`
  INSERT INTO worlds (id, name, description, author_id, thumbnail_file, content_file) VALUES (?, ?, 'd', ?, 't', 'c')
`).run(id, `Listing ${id}`, authorId);

/** A Place as an older release writes it: with a name and no account. */
const addPlace = (database, position, worldId, authorName) => database.prepare(`
  INSERT INTO event_placements (event_id, place, position, world_id, world_name, author_name, created_at)
  VALUES ('e-1', 1, ?, ?, 'Sedge Landing', ?, ?)
`).run(position, worldId, authorName, NOW);

/** A current database whose Podium table is from before the step, with one Contest and two accounts. */
const beforeStep = () => {
  const database = new Database(':memory:');
  database.pragma('foreign_keys = ON');
  migrate(database);
  database.exec(`DROP TABLE event_placements; ${OLD_PLACEMENTS}`);
  database.prepare(`
    INSERT INTO events (id, type, title, banner_text, body, starts_at, ends_at, created_at, updated_at)
    VALUES ('e-1', 'contest', 'Autumn Ruins', 'b', 'b', @now, @now, @now, @now)
  `).run({ now: NOW });
  addUser(database, 'u-wren', 'wren_hallow');
  addUser(database, 'u-lark', 'marrowlark');
  return database;
};

/** Run the boot, and keep the lines it printed. */
const boot = (database) => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    migrate(database);
    return log.mock.calls.map(([line]) => line);
  } finally {
    log.mockRestore();
  }
};

/** Each Place as `[account ID, name]`. */
const places = (database) => database
  .prepare('SELECT author_id, author_name FROM event_placements ORDER BY position').all()
  .map((place) => [place.author_id, place.author_name]);

const linked = (count, missed) => `Schema: placementAuthors linked ${count} Places to an account, and found none for ${missed}`;

describe('the boot that adds the column', () => {
  it('links by the Listing first, then by the exact name, and logs both counts', () => {
    const database = beforeStep();
    addListing(database, 'w-1', 'u-wren');
    // Another account holds the name on this Place now, so a match by name would be wrong.
    addPlace(database, 0, 'w-1', 'marrowlark');
    addPlace(database, 1, null, 'marrowlark');
    addPlace(database, 2, null, 'Marrowlark');

    expect(boot(database)).toEqual([linked(2, 1), 'Schema: applied placementAuthors']);

    expect(places(database)).toEqual([['u-wren', 'marrowlark'], ['u-lark', 'marrowlark'], [null, 'Marrowlark']]);
    database.close();
  });

  it('logs a Place that it could not link, also when it links none', () => {
    const database = beforeStep();
    addPlace(database, 0, null, 'somebody_gone');

    expect(boot(database)).toEqual([linked(0, 1), 'Schema: applied placementAuthors']);

    expect(places(database)).toEqual([[null, 'somebody_gone']]);
    database.close();
  });

  it('logs no counts when there is no Place', () => {
    const database = beforeStep();

    expect(boot(database)).toEqual(['Schema: applied placementAuthors']);
    database.close();
  });

  it('empties the ID, and keeps the Place, when the account goes', () => {
    const database = beforeStep();
    addPlace(database, 0, null, 'marrowlark');
    boot(database);

    database.prepare("DELETE FROM users WHERE id = 'u-lark'").run();

    expect(places(database)).toEqual([[null, 'marrowlark']]);
    database.close();
  });
});

describe('a later boot', () => {
  it('changes and logs nothing when every Place it can link is linked', () => {
    const database = beforeStep();
    addPlace(database, 0, null, 'marrowlark');
    addPlace(database, 1, null, 'somebody_gone');
    boot(database);
    const before = places(database);

    expect(boot(database)).toEqual([]);
    expect(places(database)).toEqual(before);
    database.close();
  });

  it('links a Place that an older release wrote, by its Listing only', () => {
    const database = beforeStep();
    boot(database);
    addListing(database, 'w-1', 'u-wren');
    addPlace(database, 0, 'w-1', 'wren_hallow');
    addPlace(database, 1, null, 'late_comer');
    addUser(database, 'u-late', 'late_comer');

    expect(boot(database)).toEqual([linked(1, 1), 'Schema: applied placementAuthors']);

    expect(places(database)).toEqual([['u-wren', 'wren_hallow'], [null, 'late_comer']]);
    expect(boot(database)).toEqual([]);
    database.close();
  });

  it('gives a Place the Placeholder’s name with its ID, after an older release erased the renamed author', () => {
    const database = beforeStep();
    addListing(database, 'w-1', 'u-wren');
    addPlace(database, 0, 'w-1', 'wren_hallow');
    boot(database);
    // The older release: the rename leaves the Podium alone, and the Erasure looks for the new name.
    database.prepare("UPDATE users SET username = 'wren_chosen' WHERE id = 'u-wren'").run();
    database.prepare('UPDATE worlds SET author_id = ?').run(PLACEHOLDER_ID);
    database.prepare("DELETE FROM users WHERE id = 'u-wren'").run();
    expect(places(database)).toEqual([[null, 'wren_hallow']]);

    boot(database);

    expect(places(database)).toEqual([[PLACEHOLDER_ID, PLACEHOLDER_USERNAME]]);
    expect(boot(database)).toEqual([]);
    database.close();
  });
});
