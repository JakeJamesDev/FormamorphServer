import { describe, it, expect, vi } from 'vitest';
import { createRequire } from 'module';
import { migrate } from './context.js';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');
const { PLACEHOLDER_ID, PLACEHOLDER_USERNAME } = require('../src/config/accountDeletion');

/**
 * The step that links each Place on a Podium, and each entry in a results Notice, to its author's account. A
 * wrong link, or one that is missing after a rollback, leaves an erased name on a public Podium or in an inbox.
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

/** Post the Contest's results Notice. Entries are `[Listing name, author name, account ID]`; without them it is plain text. */
const addNotice = (database, { entries = null, body = 'As sent', subject = 'As sent' }) => {
  const params = entries && JSON.stringify({
    title: 'Autumn Ruins',
    placements: entries.map(([world, author, id]) => ({ place: 1, world_name: world, author_name: author, ...(id && { author_id: id }) }))
  });
  database.prepare(`
    INSERT INTO messages (id, sender_as, subject, body, notice_kind, notice_params) VALUES ('m-1', 'team', ?, ?, ?, ?)
  `).run(subject, body, entries && 'eventResults', params);
  database.prepare("UPDATE events SET results_message_id = 'm-1'").run();
};

const notice = (database) => database.prepare("SELECT * FROM messages WHERE id = 'm-1'").get();

/** Each entry of the Notice as `[account ID, name]`. */
const entries = (database) => JSON.parse(notice(database).notice_params).placements
  .map((entry) => [entry.author_id ?? null, entry.author_name]);

/** Run the boot, and keep the lines it printed, warnings included. */
const boot = (database) => {
  const lines = [];
  const spies = ['log', 'warn'].map((method) => vi.spyOn(console, method).mockImplementation((line) => { lines.push(line); }));
  try {
    migrate(database);
    return lines;
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
};

/** Each Place as `[account ID, name]`. */
const places = (database) => database
  .prepare('SELECT author_id, author_name FROM event_placements ORDER BY position').all()
  .map((place) => [place.author_id, place.author_name]);

const linked = (count, missed) => `Schema: placementAuthors linked ${count} Places to an account, and found none for ${missed}`;

const linkedEntries = (count, missed) => `Schema: placementAuthors linked ${count} Notice entries to an account, and found none for ${missed}`;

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

describe('a results Notice with stored values', () => {
  it('takes the IDs of the Places, then in the boot that adds the column the exact name, and logs what is left', () => {
    const database = beforeStep();
    addListing(database, 'w-1', 'u-wren');
    // Another account holds the name on this Place now, so a match by name would be wrong.
    addPlace(database, 0, 'w-1', 'marrowlark');
    addNotice(database, {
      entries: [['Sedge Landing', 'marrowlark'], ['Taken Away', 'marrowlark'], ['Taken Away', 'Marrowlark'], ['Fen', 'somebody_gone']]
    });

    expect(boot(database)).toEqual([linked(1, 0), `${linkedEntries(2, 2)} in m-1`, 'Schema: applied placementAuthors']);

    expect(entries(database)).toEqual([
      ['u-wren', 'marrowlark'], ['u-lark', 'marrowlark'], [null, 'Marrowlark'], [null, 'somebody_gone']
    ]);
    const before = notice(database);
    expect(boot(database)).toEqual([]);
    expect(notice(database)).toEqual(before);
    database.close();
  });

  it('logs an entry that it could not link, also when it links none', () => {
    const database = beforeStep();
    addNotice(database, { entries: [['Fen', 'somebody_gone']] });

    expect(boot(database)).toEqual([`${linkedEntries(0, 1)} in m-1`, 'Schema: applied placementAuthors']);
    database.close();
  });

  it('gets its IDs at a later boot, by the Places only', () => {
    const database = beforeStep();
    boot(database);
    addListing(database, 'w-1', 'u-wren');
    addPlace(database, 0, 'w-1', 'wren_hallow');
    addNotice(database, { entries: [['Sedge Landing', 'wren_hallow'], ['Taken Away', 'marrowlark']] });

    expect(boot(database)).toEqual([linked(1, 0), `${linkedEntries(1, 1)} in m-1`, 'Schema: applied placementAuthors']);

    expect(entries(database)).toEqual([['u-wren', 'wren_hallow'], [null, 'marrowlark']]);
    expect(boot(database)).toEqual([]);
    database.close();
  });

  it('is linked when its Places already are, by both names', () => {
    const database = beforeStep();
    addPlace(database, 0, null, 'wren_hallow');
    addPlace(database, 1, null, 'marrowlark');
    boot(database);
    addNotice(database, { entries: [['Sedge Landing', 'marrowlark']] });

    expect(boot(database)).toEqual([linkedEntries(1, 0), 'Schema: applied placementAuthors']);
    expect(entries(database)).toEqual([['u-lark', 'marrowlark']]);
    database.close();
  });
});

describe('a results Notice after an older release erased a renamed author', () => {
  /** The older release: the rename leaves the Podium alone, and the Erasure looks for the new name. */
  const eraseAsBefore = (database) => {
    database.prepare("UPDATE users SET username = 'wren_chosen' WHERE id = 'u-wren'").run();
    database.prepare("UPDATE worlds SET author_id = ? WHERE author_id = 'u-wren'").run(PLACEHOLDER_ID);
    database.prepare("DELETE FROM users WHERE id = 'u-wren'").run();
  };

  const erasedPlace = () => {
    const database = beforeStep();
    addListing(database, 'w-1', 'u-wren');
    addPlace(database, 0, 'w-1', 'wren_hallow');
    addPlace(database, 1, null, 'marrowlark');
    boot(database);
    eraseAsBefore(database);
    return database;
  };

  it.each([['without an ID', undefined], ['with the ID of the account that is gone', 'u-wren']])('loses the name in stored values %s', (_label, id) => {
    const database = erasedPlace();
    addNotice(database, { entries: [['Sedge Landing', 'wren_hallow', id], ['Sedge Landing', 'marrowlark', 'u-lark']] });

    expect(boot(database)).toContain(linkedEntries(1, 0));

    expect(entries(database)).toEqual([[PLACEHOLDER_ID, PLACEHOLDER_USERNAME], ['u-lark', 'marrowlark']]);
    expect(notice(database).body)
      .toContain(`First place: Sedge Landing by ${PLACEHOLDER_USERNAME} and Sedge Landing by marrowlark`);
    expect(boot(database)).toEqual([]);
    database.close();
  });

  it('loses the name when no Place has it', () => {
    const database = beforeStep();
    boot(database);
    addNotice(database, { entries: [['Taken Away', 'wren_hallow', 'u-wren']] });
    eraseAsBefore(database);

    expect(boot(database)).toEqual([linkedEntries(1, 0), 'Schema: applied placementAuthors']);

    expect(entries(database)).toEqual([[PLACEHOLDER_ID, PLACEHOLDER_USERNAME]]);
    expect(notice(database).body).not.toContain('wren_hallow');
    expect(boot(database)).toEqual([]);
    database.close();
  });

  it('is named in the log when the older Erasure already changed the Place, because no Place has the old name', () => {
    const database = beforeStep();
    boot(database);
    addListing(database, 'w-1', 'u-wren');
    addPlace(database, 0, 'w-1', PLACEHOLDER_USERNAME);
    addNotice(database, { entries: [['Sedge Landing', 'wren_hallow']] });
    eraseAsBefore(database);

    expect(boot(database)).toEqual([linked(1, 0), `${linkedEntries(0, 1)} in m-1`, 'Schema: applied placementAuthors']);
    expect(boot(database)).toEqual([]);
    database.close();
  });

  it('loses the name in the exact phrase of a plain text, and keeps the rest', () => {
    const database = erasedPlace();
    addNotice(database, { body: 'Sedge Landing by wren_hallow won.  Sedge Landing by marrowlark too.', subject: 'Results' });

    expect(boot(database)).toEqual([linked(1, 0), 'Schema: applied placementAuthors']);

    expect(notice(database)).toMatchObject({
      body: `Sedge Landing by ${PLACEHOLDER_USERNAME} won.  Sedge Landing by marrowlark too.`, subject: 'Results', edited_at: null
    });
    expect(boot(database)).toEqual([]);
    database.close();
  });

  it('is named in the log when a reworded plain text keeps the name', () => {
    const database = erasedPlace();
    addNotice(database, { body: 'Gold goes to wren_hallow.' });

    const lines = boot(database);

    expect(lines).toContain("Results Notice m-1 of Event e-1 can still hold an account's old name.");
    expect(lines.join()).not.toContain('wren_hallow');
    expect(notice(database).body).toBe('Gold goes to wren_hallow.');
    database.close();
  });
});
