/**
 * Every table, in dependency order, as `CREATE TABLE IF NOT EXISTS`.
 *
 * The first step of every run. A fresh database gets the whole current schema from here alone; an existing
 * one gets any table it lacks. What this can never do is change a table that already exists, so a column
 * added after its table shipped has a step of its own in `steps/`, and the drift test in
 * `tests/bootSchema.test.js` proves the two paths meet at the same shape.
 */

const { columnNames } = require('./columns');
const { ACCEPTED_ANSWER_TRIGGER_SQL } = require('./triggers');
const { foldedUsernameSql } = require('../config/username');

const tableNames = (database) => database
  .prepare("SELECT name FROM sqlite_master WHERE type='table'")
  .all()
  .map((row) => row.name);

/**
 * @param {Object} database - The connection to migrate
 * @returns {boolean} Whether any table was created
 */
const apply = (database) => {
  const before = tableNames(database).length;

  // Users table
  database.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      password TEXT NOT NULL,
      email TEXT,
      status TEXT DEFAULT 'normal',
      -- When a suspension ends. Null on a suspended account means it has no end.
      suspended_until TEXT,
      account_type TEXT DEFAULT 'normal',
      -- The profile image: a filename under the avatars directory, and when it last changed. Null for
      -- an account that has never set one, which is most of them.
      avatar_file TEXT,
      avatar_updated_at TEXT,
      -- When they last opened their notification feed. The feed itself is computed from the follows and
      -- worlds tables, so this one stamp is all the unread state there is.
      feed_seen_at TEXT,
      -- Bumped to invalidate every signed-in session at once. A token carries the value it was minted
      -- under; the auth middleware refuses one that no longer matches. Without it a stolen token stays good for
      -- its full life no matter what the owner or an admin does about the breach.
      token_version INTEGER NOT NULL DEFAULT 0,
      -- When this account asked to be erased, and whether its published work goes with it. Both are
      -- cleared by a login inside the grace period, which is the whole of how a request is cancelled:
      -- nothing is hidden or moved while the stamp stands, so cancelling has nothing to restore.
      deletion_requested_at TEXT,
      deletion_removes_content INTEGER NOT NULL DEFAULT 0,
      -- When the address above was proven to belong to whoever holds this account, by opening the link
      -- mailed to it. Null until then, and cleared again whenever the address changes. The account
      -- works either way: verification is what password reset needs, not what signing in needs.
      email_verified_at TEXT,
      -- When the address above was set; a mail event for a mail sent before this is about an old address.
      email_set_at TEXT,
      -- Set by a hard bounce or a complaint (\`bounce\` or \`complaint\`); no account mail goes out while set.
      email_marker TEXT,
      email_marked_at TEXT,
      -- When an admin made this account a trusted author, whose uploads skip review. Null when not.
      trusted_at TEXT,
      -- When staff took this account's access to Supporter content away. Null when it has access.
      supporter_content_revoked_at TEXT,
      -- The Account Language: the UI Language the client last reported. Null until a report.
      language TEXT,
      -- Set when the name breaks the username rule or is a newer case twin; the rename route clears it.
      username_rename_required INTEGER NOT NULL DEFAULT 0,
      -- The name folded for every lookup; see \`foldedUsernameSql\`.
      username_key TEXT GENERATED ALWAYS AS (${foldedUsernameSql('username')}) VIRTUAL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // Worlds table
  database.exec(`
    CREATE TABLE IF NOT EXISTS worlds (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL,
      author_id TEXT NOT NULL,
      thumbnail_file TEXT NOT NULL,
      content_file TEXT NOT NULL,
      downloads INTEGER DEFAULT 0,
      comment_count INTEGER DEFAULT 0,
      -- How many Changelog Entries the listing has, kept by the changelog writes.
      changelog_count INTEGER NOT NULL DEFAULT 0,
      tags TEXT,
      spoiler INTEGER DEFAULT 0,
      kind TEXT NOT NULL DEFAULT 'world',
      -- An Avatar's own license terms, as JSON, derived from the file at publish. Only model rows fill
      -- it, and only a listing opened on its own is served it: the catalog list projection drops it.
      model_license TEXT,
      -- The models a prompt says it works with, as a JSON array of strings. Every other kind holds '[]'.
      models TEXT NOT NULL DEFAULT '[]',
      -- The app version a prompt's preset was made for, from its content. Null for every other kind.
      app_version TEXT,
      -- Quarantine: hidden from everyone but its author and the admins, and deleted when the deadline
      -- passes unless an admin releases it first. The extension flag is per-episode, cleared on
      -- release, so a listing quarantined again later gets its one grace extension afresh.
      quarantined_at TEXT,
      quarantine_expires_at TEXT,
      quarantine_extended INTEGER NOT NULL DEFAULT 0,
      -- The contest this listing was published into, if any. Set at publish and cleared by a withdrawal,
      -- never moved: a listing enters at most one contest, on the day it appears.
      contest_event_id TEXT,
      -- How the listing is shown. An unlisted listing is hidden from discovery but not from existence: its
      -- author and staff see it as normal, everyone else reaches it only through a world that requires it.
      visibility TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'unlisted')),
      -- Bumped by every update that changes what a downloader receives. A client compares it with the
      -- one it downloaded to know the source changed; the server keeps no version behind it.
      revision INTEGER NOT NULL DEFAULT 1,
      -- Whether the thumbnail is the server's stand-in for an entity published without art. A client
      -- draws its own art for a flagged listing instead of the stored copy.
      placeholder INTEGER NOT NULL DEFAULT 0,
      -- Staff-set. Its content lives in the private Supporter area and only the gated route serves it.
      supporter_only INTEGER NOT NULL DEFAULT 0,
      -- When a Supporter-only listing opens to everyone (ISO). Null means no end. Past it, every read treats
      -- the listing as public; the hourly sweep then clears the flag.
      supporter_until TEXT,
      -- When a listing stopped being Supporter-only, by the sweep or by staff. Clients keep Supporter Copies
      -- of these listings while the account qualifies.
      supporter_expired_at TEXT,
      -- Listing review: approved, pending or rejected. Anything but approved is seen only by its
      -- author and staff. The queued time orders the review queue; a re-edit leaves it alone.
      moderation_state TEXT NOT NULL DEFAULT 'approved',
      moderation_queued_at TEXT,
      -- When the listing first went live, which the catalog's newest sort reads. Null while it waits.
      listed_at TEXT,
      -- When staff pinned the listing; pinned listings sort first. Null when not pinned.
      pinned_at TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (author_id) REFERENCES users (id),
      -- SET NULL rather than the default: a plain reference would make an event with entries impossible
      -- to delete, which is precisely what the delete route is for.
      FOREIGN KEY (contest_event_id) REFERENCES events (id) ON DELETE SET NULL
    )
  `);

  // What a world requires: one row per source listing its author declared necessary. The world side
  // cascades, because a declaration has no meaning without the world that made it. The source side is
  // deliberately not a foreign key: a source may be deleted while worlds still name it, and the row that
  // survives is what lets dependency resolution answer "not found" instead of silently forgetting it.
  database.exec(`
    CREATE TABLE IF NOT EXISTS listing_dependencies (
      world_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (world_id, source_id),
      FOREIGN KEY (world_id) REFERENCES worlds (id) ON DELETE CASCADE
    )
  `);

  // What a component is offered for: one row per world its author declared it compatible with, carrying
  // the world author's answer. The component author writes the row; only the world author writes the
  // review state. `reviewed_revision` is the component's revision when the world author last answered,
  // so "updated since review" is a comparison rather than a flag somebody has to remember to set.
  // Cascades on both sides: an offering for a deleted world, or of a deleted component, means nothing.
  database.exec(`
    CREATE TABLE IF NOT EXISTS listing_compatibility (
      component_id TEXT NOT NULL,
      world_id TEXT NOT NULL,
      review_state TEXT NOT NULL DEFAULT 'unreviewed' CHECK (review_state IN ('unreviewed', 'approved', 'declined')),
      reviewed_revision INTEGER,
      reviewed_at TEXT,
      created_at TEXT NOT NULL,
      PRIMARY KEY (component_id, world_id),
      FOREIGN KEY (component_id) REFERENCES worlds (id) ON DELETE CASCADE,
      FOREIGN KEY (world_id) REFERENCES worlds (id) ON DELETE CASCADE
    )
  `);

  // Comments table
  database.exec(`
    CREATE TABLE IF NOT EXISTS comments (
      id TEXT PRIMARY KEY,
      content TEXT NOT NULL,
      world_id TEXT NOT NULL,
      author_id TEXT NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      -- Set the first time the commenter rewrites it, so the thread can say "edited". updated_at is
      -- stamped at insert and so cannot tell an edited comment from an untouched one.
      edited_at TEXT,
      FOREIGN KEY (world_id) REFERENCES worlds (id) ON DELETE CASCADE,
      FOREIGN KEY (author_id) REFERENCES users (id)
    )
  `);

  // A listing's author-maintained update history: one row per Changelog Entry. Its own table rather than
  // columns on `worlds`, because the catalog list projection selects the whole listing row — a column here
  // would ride along with every card on every page for something only one open listing ever shows.
  //
  // `entry_date` is the author's own date for the update and is what the list is sorted by; `created_at`
  // only breaks its ties. The two are separate so a history backfilled years late still reads as the
  // history it is rather than as one day of writing. Cascades: the history goes with the listing.
  database.exec(`
    CREATE TABLE IF NOT EXISTS world_changelog (
      id TEXT PRIMARY KEY,
      world_id TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      entry_date TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (world_id) REFERENCES worlds (id) ON DELETE CASCADE
    )
  `);

  // An author's edit to an approved listing, waiting for a mod. One row per listing at most. `fields` is
  // JSON of the worlds columns it replaces; a null side-edit column means that edit is not part of it.
  // The two file names point into the pending directory, never at a live file.
  database.exec(`
    CREATE TABLE IF NOT EXISTS pending_updates (
      world_id TEXT PRIMARY KEY,
      fields TEXT NOT NULL DEFAULT '{}',
      dependencies TEXT,
      compatibility TEXT,
      spoiler INTEGER,
      changelog TEXT NOT NULL DEFAULT '[]',
      content_file TEXT,
      thumbnail_file TEXT,
      submitted_at TEXT NOT NULL,
      queued_at TEXT NOT NULL,
      FOREIGN KEY (world_id) REFERENCES worlds (id) ON DELETE CASCADE
    )
  `);

  // Messages table — admin-authored, one-way. `recipient_id` NULL means a broadcast; `recalled_at` is a
  // soft delete that hides it from users while keeping the audit trail. `created_at` is CURRENT_TIMESTAMP
  // so it shares a format with `users.created_at`, which the broadcast visibility rule compares against.
  //
  // `scope` is one escalating choice rather than separate audience/dismissible flags, because pinning
  // something always means everyone gets it: `existing` (accounts that predate it, dismissible), `new`
  // (also later signups, dismissible), `pinned` (also later signups, and cannot be dismissed).
  database.exec(`
    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      -- Nullable, and SET NULL on delete: a deleted admin's notices stay where they were read. Cascading
      -- would pull a suspension notice out of an inbox while the suspension itself stood.
      sender_id TEXT,
      sender_as TEXT NOT NULL DEFAULT 'team' CHECK (sender_as IN ('team', 'username')),
      recipient_id TEXT,
      subject TEXT NOT NULL,
      body TEXT NOT NULL,
      severity TEXT NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'warning', 'urgent')),
      scope TEXT NOT NULL DEFAULT 'existing' CHECK (scope IN ('existing', 'new', 'pinned')),
      recalled_at TEXT,
      edited_at TEXT,
      -- A server notice's catalog kind and values, rendered per reader. Null for literal text.
      notice_kind TEXT,
      notice_params TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (sender_id) REFERENCES users (id) ON DELETE SET NULL,
      FOREIGN KEY (recipient_id) REFERENCES users (id) ON DELETE CASCADE
    )
  `);

  // Per-user read/dismiss state. Split from `messages` because one broadcast row has one such state per
  // user; a 1:1 message just never gets more than one.
  database.exec(`
    CREATE TABLE IF NOT EXISTS message_states (
      message_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      read_at TEXT,
      dismissed_at TEXT,
      PRIMARY KEY (message_id, user_id),
      FOREIGN KEY (message_id) REFERENCES messages (id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
    )
  `);

  // Authored popups shown at publish time. Two fixed rows, created on demand by the admin editor:
  // `upload_gate` (blocking, must be accepted once) and `tag_notice` (advisory, shown whenever one of
  // its tags is present). Neither exists until an admin writes it, so an untouched server gates nothing.
  //
  // `acceptance_version` is what invalidates acceptances. Comparing an acceptance date against the
  // policy's edit date would mean comparing timestamps written in two different formats — the exact
  // trap the message visibility rule already had to work around. A counter has no such ambiguity:
  // requiring re-acceptance bumps it, and an acceptance is current only if it matches.
  database.exec(`
    CREATE TABLE IF NOT EXISTS policies (
      id TEXT PRIMARY KEY,
      enabled INTEGER NOT NULL DEFAULT 0,
      title TEXT NOT NULL DEFAULT '',
      body TEXT NOT NULL DEFAULT '',
      tags TEXT NOT NULL DEFAULT '[]',
      acceptance_version INTEGER NOT NULL DEFAULT 1,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);

  database.exec(`
    CREATE TABLE IF NOT EXISTS policy_acceptances (
      policy_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      accepted_version INTEGER NOT NULL,
      accepted_at TEXT NOT NULL,
      -- A decline is recorded too, so an admin can tell "hasn't been asked yet" from "was asked and said no".
      response TEXT NOT NULL DEFAULT 'accepted' CHECK (response IN ('accepted', 'declined')),
      PRIMARY KEY (policy_id, user_id),
      FOREIGN KEY (policy_id) REFERENCES policies (id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
    )
  `);

  // User-filed feedback: bug reports, suggestions and questions. One tree with a `type` branch rather
  // than parallel systems — a thread, a status and a read-marker mean the same thing on each, and only the
  // vocabulary and who may write differ.
  //
  // `status` and `category` are checked per type, so a suggestion can't be marked 'confirmed' and a bug
  // can't be filed under 'interface'. The `feedbackQuestions` step mirrors these checks. `reporter_id` is
  // nullable and SET NULL rather than cascading: a suggestion others have voted on and discussed must
  // outlive the account that happened to file it.
  // `locked_at` closes a thread to further replies while leaving it readable.
  database.exec(`
    CREATE TABLE IF NOT EXISTS feedback (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL DEFAULT 'bug' CHECK (type IN ('bug', 'suggestion', 'question')),
      reporter_id TEXT,
      -- What the reporter was when they filed it, so a later promotion or demotion never rewrites the
      -- badge on a report they already sent. Null for rows written before the column, which fall back
      -- to the live account type. Mirrors feedback_comments.author_role.
      reporter_role TEXT,
      title TEXT NOT NULL,
      category TEXT NOT NULL,
      body TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open',
      -- What the client reported about itself (version, platform), shown to the reporter before sending.
      -- Bugs only: a suggestion is about the game, not about the machine it was written on.
      diagnostics TEXT NOT NULL DEFAULT '{}',
      locked_at TEXT,
      -- Set the first time the report is rewritten, so the thread can say "edited". The other reader may
      -- already have read the earlier wording.
      edited_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      -- A question's accepted answer, one comment on this thread. A trigger reopens the question when
      -- that comment is deleted.
      accepted_comment_id TEXT REFERENCES feedback_comments (id) ON DELETE SET NULL,
      -- The short name of a thread, one sequence for every type. The default is only what ALTER needs to
      -- add the column to an old table; Feedback.create always writes the real number, and the unique
      -- index refuses a second 0.
      number INTEGER NOT NULL DEFAULT 0,
      CHECK (
        (type = 'bug' AND status IN ('open', 'need_info', 'confirmed', 'pending_release', 'resolved', 'wontfix', 'duplicate')
                      AND category IN ('crash', 'ai', 'editor', 'community', 'visuals', 'other'))
        OR
        (type = 'suggestion' AND status IN ('open', 'considering', 'planned', 'pending_release', 'declined', 'done')
                             AND category IN ('gameplay', 'writing', 'editor', 'community', 'interface', 'other'))
        OR
        (type = 'question' AND status IN ('open', 'answered', 'closed')
                           AND category IN ('gameplay', 'editor', 'setup', 'community', 'account', 'other'))
      ),
      FOREIGN KEY (reporter_id) REFERENCES users (id) ON DELETE SET NULL
    )
  `);

  database.exec(`
    CREATE TABLE IF NOT EXISTS feedback_comments (
      id TEXT PRIMARY KEY,
      feedback_id TEXT NOT NULL,
      -- Nullable for the same reason as the message sender: a deleted author leaves the thread
      -- readable rather than tearing their half of the conversation out of it.
      author_id TEXT,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL,
      -- Set the first time an author rewrites their own comment, so the thread can say "edited".
      edited_at TEXT,
      -- What the author was when they wrote it. Snapshotted rather than joined, so a later promotion or
      -- demotion cannot rewrite the signature on replies somebody has already read. Null on rows written
      -- before this existed, which fall back to the live account type.
      author_role TEXT,
      FOREIGN KEY (feedback_id) REFERENCES feedback (id) ON DELETE CASCADE,
      FOREIGN KEY (author_id) REFERENCES users (id) ON DELETE SET NULL
    )
  `);

  // An older `feedback` gets this trigger from the acceptedAnswer step, after its rebuild and column.
  if (columnNames(database, 'feedback').includes('accepted_comment_id')) database.exec(ACCEPTED_ANSWER_TRIGGER_SQL);

  // The last thread number handed out. Kept apart from the threads so deleting the newest one never frees
  // its number for the next: a link to a deleted thread must not open a different one.
  database.exec(`
    CREATE TABLE IF NOT EXISTS feedback_sequence (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      last_number INTEGER NOT NULL
    )
  `);

  // One row per reader per thread. The badge counts threads holding a comment newer than this, written
  // by somebody else — the same shape as message read-state, kept separate because a thread is read as
  // a whole rather than message by message. Written only for someone the thread badges, so a passing
  // reader of the public queue leaves nothing behind.
  database.exec(`
    CREATE TABLE IF NOT EXISTS feedback_reads (
      feedback_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      PRIMARY KEY (feedback_id, user_id),
      FOREIGN KEY (feedback_id) REFERENCES feedback (id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
    )
  `);

  // One vote per account per suggestion or question. Filing counts as one, so nothing sits at zero that
  // its own author wanted. Cascades on both sides: a deleted account takes its votes with it.
  database.exec(`
    CREATE TABLE IF NOT EXISTS feedback_votes (
      feedback_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (feedback_id, user_id),
      FOREIGN KEY (feedback_id) REFERENCES feedback (id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
    )
  `);

  // Who each post mentions: the thread body when `comment_id` is null, else that comment. Rewritten with
  // the post, so it always matches the current text. `created_at` is when the mention first appeared.
  database.exec(`
    CREATE TABLE IF NOT EXISTS feedback_mentions (
      feedback_id TEXT NOT NULL,
      comment_id TEXT,
      user_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (feedback_id) REFERENCES feedback (id) ON DELETE CASCADE,
      FOREIGN KEY (comment_id) REFERENCES feedback_comments (id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
    )
  `);

  // One like per account per listing. Separate from the `downloads` counter on the row rather than a
  // second column beside it, because the two answer different questions: downloads count how many people
  // tried something, likes how many were glad they did — and only the second needs to know who, so it can
  // be taken back. Cascades on both sides: a deleted account or listing takes its likes with it.
  database.exec(`
    CREATE TABLE IF NOT EXISTS world_likes (
      world_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      -- When a Claim moved an Anonymous Like onto this account, and null on a like given as an account.
      -- The created_at beside it stays the instant the heart was first pressed, so a liked list reads in
      -- the order the person actually liked things. That leaves staff a fresh account holding likes older
      -- than itself, which reads like a ring until this column says where they came from.
      claimed_at TEXT,
      -- Tor, VPN or hosting, when collection was on and the address matched; blanked at ninety days.
      network_kind TEXT,
      PRIMARY KEY (world_id, user_id),
      FOREIGN KEY (world_id) REFERENCES worlds (id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
    )
  `);

  // One Anonymous Like per Install per listing. The guest half of the same number: a mark from a copy of
  // the app rather than from an account, summed with `world_likes` everywhere the room sees a count.
  //
  // The Install id is stored plain, because it is a random id the app made for itself and names nothing
  // else. The address is not stored at all, only `sha256(salt + address)` the way a Signal holds one, and
  // the hash is blanked once it is past retention while the like itself stays — the like is the person's,
  // the hash only limits abuse. The browser family is the same coarse tiebreaker it is on a Signal.
  //
  // Cascades on the listing, which is the only side there is: there is no account to cascade from, and
  // that is exactly what a Claim exists to fix.
  database.exec(`
    CREATE TABLE IF NOT EXISTS anonymous_likes (
      world_id TEXT NOT NULL,
      install_id TEXT NOT NULL,
      address_hash TEXT NOT NULL,
      browser_family TEXT NOT NULL,
      created_at TEXT NOT NULL,
      -- Tor, VPN or hosting, when collection was on and the address matched; blanked with the hash.
      network_kind TEXT,
      PRIMARY KEY (world_id, install_id),
      FOREIGN KEY (world_id) REFERENCES worlds (id) ON DELETE CASCADE
    )
  `);

  // Which account last claimed an Install. One row per Install, so signing in on a shared computer moves
  // the link rather than adding a second one: the question this answers is "whose marks are these now",
  // and two answers would be no answer.
  //
  // It is what stops signing out being a way to like twice. Once an account has claimed an Install, the
  // guest route reads this link and follows the account's own rules — already liked, wrote it, suspended.
  //
  // Cascades on the account, which is the whole of its erasure story: the row says an account was here,
  // so it has to go when the account does. There is deliberately no cascade back the other way, because
  // an Install is not a row anybody can delete.
  database.exec(`
    CREATE TABLE IF NOT EXISTS install_claims (
      install_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
    )
  `);

  // Who follows whom. The pair is the key, so following twice is a no-op rather than a second row, and
  // both sides cascade — a deleted account leaves neither dangling followers nor a feed of a ghost.
  //
  // The created_at is load-bearing rather than bookkeeping: the notification feed asks for listings newer
  // than it, so following somebody shows what they do next instead of dumping their back catalog.
  database.exec(`
    CREATE TABLE IF NOT EXISTS follows (
      follower_id TEXT NOT NULL,
      followed_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (follower_id, followed_id),
      FOREIGN KEY (follower_id) REFERENCES users (id) ON DELETE CASCADE,
      FOREIGN KEY (followed_id) REFERENCES users (id) ON DELETE CASCADE
    )
  `);

  // Timed community happenings: a contest with entries and a podium, or a plain announcement. One table
  // with nullable per-type columns, the same shape `worlds` uses for its kinds — a future type adds
  // columns rather than a table, and every reader keeps working.
  //
  // There is deliberately no status column. Scheduled, active and ended are read off the window, so no
  // writer can leave a row claiming a state its own dates disagree with; `cancelled_at` is the one thing
  // the dates cannot say. Timestamps are written ISO here, and every comparison goes through `datetime()`
  // because the tables this joins against default to CURRENT_TIMESTAMP's format instead.
  //
  // The message ids are what the transitions leave behind: the pinned notice posted at the start, the
  // notice posted at the end, and the results announcement. They are nullable and SET NULL on delete, so
  // recalling or pruning a message never takes the event with it. `results_announced_at` is what makes a
  // contest decided — the stamp, not any one place, so a podium can be edited afterwards without the
  // contest ever un-deciding.
  database.exec(`
    CREATE TABLE IF NOT EXISTS events (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL DEFAULT 'announcement' CHECK (type IN ('contest', 'announcement')),
      title TEXT NOT NULL,
      banner_text TEXT NOT NULL,
      body TEXT NOT NULL,
      rules_text TEXT,
      -- The organizer's own presentation for the poster band: a color, and a file the poster route
      -- serves. Both optional — an event with neither renders in the app's default band.
      poster_color TEXT,
      poster_image TEXT,
      -- Where that artwork is framed inside the band: a zoom and a focal point, as JSON. One column
      -- because the three numbers are one choice, and two of them is a placement nothing could render.
      poster_placement TEXT,
      starts_at TEXT NOT NULL,
      ends_at TEXT NOT NULL,
      cancelled_at TEXT,
      start_message_id TEXT,
      end_message_id TEXT,
      results_message_id TEXT,
      results_announced_at TEXT,
      created_by TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (start_message_id) REFERENCES messages (id) ON DELETE SET NULL,
      FOREIGN KEY (end_message_id) REFERENCES messages (id) ON DELETE SET NULL,
      FOREIGN KEY (results_message_id) REFERENCES messages (id) ON DELETE SET NULL,
      FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL
    )
  `);

  // A contest's podium: one row per placed world, at a place of 1, 2 or 3. Its own table rather than
  // columns on `events`, because a place is a relationship to a listing and a contest has several.
  //
  // Any number of worlds can share a place, so the key carries `position` — the order inside a place,
  // from 0. That also keeps rows apart once a taken-down listing has left them with no world id to differ
  // on, which a key on (event, world) could not. One place per world is the unique beside it.
  //
  // `world_id` is SET NULL on delete while the two names are snapshots, for the reason the audit log
  // snapshots its own: the archive has to still read after the listing is gone.
  //
  // `author_id` is left to the `placementAuthors` step, where its absence marks the boot that also matches by name.
  database.exec(`
    CREATE TABLE IF NOT EXISTS event_placements (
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
    )
  `);

  // Append-only record of what was done to accounts and to published work. Every name is a *snapshot*
  // rather than a join: the whole point is that an entry still reads after the world, the comment or the
  // account it describes is gone. Nothing here references another table, and nothing cascades.
  //
  // No delete route exists for this — an audit trail somebody can edit is not one.
  database.exec(`
    CREATE TABLE IF NOT EXISTS audit_log (
      -- Plain rowid alias rather than AUTOINCREMENT: nothing is ever deleted here, so ids only ever
      -- climb, and AUTOINCREMENT would add SQLite's own bookkeeping table for a guarantee already held.
      id INTEGER PRIMARY KEY,
      action TEXT NOT NULL,
      -- Who did it, as they were at the time. The id is kept for filtering; the name is what shows.
      actor_id TEXT,
      actor_username TEXT,
      -- What they were at the time. actor_was_admin predates the mod team and cannot tell a mod from an
      -- ordinary account; it is kept so old rows still read, and derived from the role for new ones.
      actor_was_admin INTEGER NOT NULL DEFAULT 0,
      actor_role TEXT,
      -- Who it was done to, when that is somebody other than the actor.
      target_user_id TEXT,
      target_username TEXT,
      -- What it was done to: a kind (world, entity, dictionary, comment, account) and its name.
      target_kind TEXT,
      target_name TEXT,
      -- Enough of what was removed to know what it was, never the whole of it.
      snippet TEXT,
      -- The id of what it was done to, for the entries that link back to it. Null on actions that record none.
      target_id TEXT,
      created_at TEXT NOT NULL
    )
  `);

  // What the room told staff about. Its own private table rather than a branch of `feedback`, because
  // feedback's visibility rules make a suggestion public and nothing here may ever be — the author of
  // reported content must never be able to read who reported them.
  database.exec(`
    CREATE TABLE IF NOT EXISTS reports (
      id TEXT PRIMARY KEY,
      -- SET NULL rather than CASCADE: a ticket outlives the account that filed it, exactly as feedback does.
      reporter_id TEXT,
      -- Polymorphic on purpose, and so deliberately without a foreign key: the three targets live in three
      -- tables, and a report has to survive its target being deleted, which is one of the ways one ends.
      target_kind TEXT NOT NULL CHECK (target_kind IN ('listing', 'comment', 'profile')),
      target_id TEXT NOT NULL,
      -- What the target was at filing time. Snapshots, for the audit log's reason: the ticket has to still
      -- read after the listing, the comment or the account it describes is gone.
      target_name TEXT,
      target_author_id TEXT,
      target_author_username TEXT,
      target_snippet TEXT,
      -- Where the target sits, when it sits inside something: a comment's listing. What makes the queue's
      -- "view in context" possible at all, since the target id alone names a comment nothing can navigate to.
      target_parent_id TEXT,
      category TEXT NOT NULL,
      details TEXT,
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
      -- Set only on resolution, and only ever to one of the two answers a reporter is owed.
      outcome TEXT CHECK (outcome IN ('actioned', 'dismissed')),
      -- When the target stopped existing while the report was still open. The report stays open.
      target_gone_at TEXT,
      resolved_at TEXT,
      resolved_by TEXT,
      resolution_note TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (reporter_id) REFERENCES users (id) ON DELETE SET NULL,
      FOREIGN KEY (resolved_by) REFERENCES users (id) ON DELETE SET NULL
    )
  `);

  // One row per account action that a ring of accounts would have to repeat: a salted hash of the client
  // address and a coarse browser family, kept for 90 days and then swept. Append-only, and inert on its
  // own — nothing reads it automatically and nothing acts on it. Staff read it to see whether two accounts
  // came from one place; the decision stays theirs.
  //
  // The address is never stored, only `sha256(salt + address)`, so the table links accounts to each other
  // without holding an address anyone could read back. Rotating the salt in the environment unlinks every
  // row at once, which is the emergency lever.
  //
  // The browser family is stored plain because it is a tiebreaker, not an identifier: a household on two
  // browsers reads as two people. Cascades, so erasing an account erases what it left here.
  database.exec(`
    CREATE TABLE IF NOT EXISTS signals (
      -- Plain rowid alias, like the audit log's: rows only ever arrive and expire, never move.
      id INTEGER PRIMARY KEY,
      user_id TEXT NOT NULL,
      event TEXT NOT NULL CHECK (event IN ('signup', 'login', 'like', 'publish', 'comment', 'follow')),
      address_hash TEXT NOT NULL,
      browser_family TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
    )
  `);

  // One row per verification or reset link that has been mailed out. The token itself is never here:
  // the row keeps `sha256(token)` and the mail keeps the token, so a leak of this table hands out no
  // working links. A row is consumed rather than deleted, which is what makes a second use of the same
  // link tell itself apart from a link that never existed.
  //
  // Cascades, so erasing an account takes its outstanding links with it.
  database.exec(`
    CREATE TABLE IF NOT EXISTS account_tokens (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      purpose TEXT NOT NULL CHECK (purpose IN ('verify', 'reset')),
      token_hash TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      consumed_at TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
    )
  `);

  // What staff can change without a deploy, one JSON value per key. No row is seeded: a key nobody has
  // written reads as the default declared in `config/settings`, which is what lets a setting be empty by
  // default without a seeded row to keep in step with the code.
  database.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);

  // One row per Patreon link. Both sides are unique, so one pledge flairs one account. No Patreon token is
  // kept. Cascades, so erasing an account frees its Patreon user ID to link again.
  database.exec(`
    CREATE TABLE IF NOT EXISTS patreon_links (
      user_id TEXT PRIMARY KEY,
      patreon_user_id TEXT NOT NULL UNIQUE,
      tier TEXT CHECK (tier IN ('supporter', 'supporter_plus', 'supporter_top')),
      pledge_start TEXT,
      show_flair INTEGER NOT NULL DEFAULT 1,
      checked_at TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
    )
  `);

  // A Patreon approval waiting for its account to confirm it. The row keeps `sha256(token)`; the token
  // reaches only the approving browser. Spent on any confirm attempt, so a token works at most once.
  database.exec(`
    CREATE TABLE IF NOT EXISTS patreon_pending_links (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      patreon_user_id TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
    )
  `);

  // The watermark number each account's Supporter downloads carry, one per account for good. Random, so a
  // number read out of a leak says nothing about the account until staff look it up here.
  database.exec(`
    CREATE TABLE IF NOT EXISTS watermark_marks (
      user_id TEXT PRIMARY KEY,
      mark INTEGER NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
    )
  `);

  // One row per Formamorph AI call: what it reserved, then what it cost, in micro-dollars. No prompt or
  // reply text, ever. `user_id` has no foreign key: erasure sets it null and the row stays with its
  // subject, so the week and the day keep their sums. `retry` is the proxy's second attempt at a call and
  // takes no turn-cap slot. `stopped` is an attempt stopped before any reply text: on the day's spend, off
  // the player's allowance. `first_token_ms` and `max_gap_ms` are null on a whole reply or a stream with no
  // output. `failure` is a fixed cause on an `error` row, never upstream text. `max_tokens` (capped) and
  // `reserve_micros` are what admission held and never change on settle. `client_version` is null for a
  // request with no readable client header.
  database.exec(`
    CREATE TABLE IF NOT EXISTS hosted_usage (
      id INTEGER PRIMARY KEY,
      subject TEXT NOT NULL,
      user_id TEXT,
      turn_id TEXT NOT NULL,
      tier TEXT NOT NULL,
      estimated_prompt_tokens INTEGER NOT NULL,
      prompt_tokens INTEGER,
      cached_tokens INTEGER,
      output_tokens INTEGER,
      cost_micros INTEGER NOT NULL,
      cost_source TEXT CHECK (cost_source IN ('upstream', 'computed', 'estimated')),
      started_at TEXT NOT NULL,
      duration_ms INTEGER,
      status TEXT NOT NULL CHECK (status IN ('open', 'ok', 'aborted', 'error', 'swept')),
      retry INTEGER NOT NULL DEFAULT 0,
      stopped INTEGER NOT NULL DEFAULT 0,
      first_token_ms INTEGER,
      max_gap_ms INTEGER,
      finish_reason TEXT,
      failure TEXT,
      max_tokens INTEGER,
      reserve_micros INTEGER,
      client_version TEXT
    )
  `);

  // One row per UTC day whose spend reached the daily ceiling. A lift holds for the rest of that day.
  database.exec(`
    CREATE TABLE IF NOT EXISTS hosted_pause (
      day TEXT PRIMARY KEY,
      paused_at TEXT NOT NULL,
      lifted_at TEXT,
      lifted_by TEXT
    )
  `);

  // The provider's own spend for the server key per UTC day, beside what the usage rows summed to.
  database.exec(`
    CREATE TABLE IF NOT EXISTS hosted_provider_spend (
      day TEXT PRIMARY KEY,
      provider_micros INTEGER NOT NULL,
      recorded_micros INTEGER NOT NULL,
      read_at TEXT NOT NULL
    )
  `);

  // Anonymous per-day totals for the Formamorph AI offer. A day, a step and a count; nothing else.
  database.exec(`
    CREATE TABLE IF NOT EXISTS funnel_totals (
      day TEXT NOT NULL,
      step TEXT NOT NULL,
      count INTEGER NOT NULL,
      PRIMARY KEY (day, step)
    )
  `);

  // Discord help bot: one row per model call, with its tokens and its cost at the setting's prices.
  database.exec(`
    CREATE TABLE IF NOT EXISTS discord_usage (
      id INTEGER PRIMARY KEY,
      created_at TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('answer', 'check', 'note')),
      model TEXT NOT NULL,
      player_id TEXT,
      message_id TEXT,
      input_tokens INTEGER NOT NULL,
      output_tokens INTEGER NOT NULL,
      cache_write_tokens INTEGER NOT NULL,
      cache_read_tokens INTEGER NOT NULL,
      cost_micros INTEGER NOT NULL
    )
  `);

  // Discord help bot: one row per UTC day whose spend reached the ceiling. A resume holds for the rest of that day.
  database.exec(`
    CREATE TABLE IF NOT EXISTS discord_ceiling_pause (
      day TEXT PRIMARY KEY,
      paused_at TEXT NOT NULL,
      lifted_at TEXT,
      lifted_by TEXT
    )
  `);

  // Discord help bot: each message it posted, and the player message it answers. The hand-off line after a 👎 names the
  // rated answer's post instead. `rated` is 1 on the post with an answer's rating buttons.
  database.exec(`
    CREATE TABLE IF NOT EXISTS discord_replies (
      message_id TEXT PRIMARY KEY,
      channel_id TEXT NOT NULL,
      player_message_id TEXT NOT NULL,
      player_id TEXT NOT NULL,
      part INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      rated INTEGER NOT NULL DEFAULT 0
    )
  `);

  // Discord help bot: per-player limit counters, one row per reply slot or per window's over-limit reaction.
  database.exec(`
    CREATE TABLE IF NOT EXISTS discord_limit_counts (
      id INTEGER PRIMARY KEY,
      player_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('answer', 'handoff', 'decline', 'image', 'reaction')),
      limit_window TEXT,
      created_at TEXT NOT NULL
    )
  `);

  // Discord help bot: the #help log. Each human message in #help and its threads, and each message the bot posted.
  // `screen` is the verdict of Post screening on a message; null when no check read it. `screen_failures` is how many
  // billed checks of its current text and readings gave no usable verdict.
  // `transcription` is the image read's JSON `{ images, notRead }`; null when no read stored one. Never the image.
  // `image_read_owed` is 1 while an image read for a pair waits for the hourly recheck.
  // `thread_id` names the thread a channel message belongs to when it is not the one the thread was started on.
  // `image_count` is how many readable images the message has, whether or not a read stored them; null when not known.
  database.exec(`
    CREATE TABLE IF NOT EXISTS discord_help_log (
      message_id TEXT PRIMARY KEY,
      channel_id TEXT NOT NULL,
      author_id TEXT NOT NULL,
      content TEXT NOT NULL,
      reply_to TEXT,
      created_at TEXT NOT NULL,
      screen TEXT CHECK (screen IN ('clean', 'explicit', 'failed')),
      transcription TEXT,
      image_read_owed INTEGER,
      thread_id TEXT,
      image_count INTEGER,
      screen_failures INTEGER NOT NULL DEFAULT 0
    )
  `);

  // Discord help bot: each thread in #help. A thread started on a message has that message's id.
  // `asker_id` is the player the thread is for, null for none. /forget-me clears it and the title.
  // `handed_off` is 1 once a hand-off or a decline went in it. `solved` is 1 while it is marked solved.
  // `mark_channel_id` and `mark_id` name the message the bot's ✅ stands on, null for none.
  // `button_post_id` is the bot's post that has the Mark solved button, null for none.
  // `judged_id` is the newest post a judgment covered, and `judged_at` when it read the thread. `written_id` is the
  // newest post a solved verdict, a forced solve or a 👍 draft covered, so solving again with no newer post needs no call.
  // `summary_owed` is 1 while a forced solve waits for its summary. `summary_at` is the last usable summary call;
  // `summary_tried_at` a failed or a waiting one after it, `summary_tries` how many gave unusable output, and `screen_tries`
  // how many had a failed image read. Failed checks count on their post, in `screen_failures` of the log.
  // `rejected_id` is the newest post when the user reopened the thread, null when they did not or undid it.
  // `erased_id` is the newest post when its saved answer was deleted or expired, or when a row made again found only expired
  // posts of the user: no judgment until the user posts after it. `edited_id` is the one of that saved answer.
  database.exec(`
    CREATE TABLE IF NOT EXISTS discord_threads (
      thread_id TEXT PRIMARY KEY,
      asker_id TEXT,
      title TEXT,
      archived INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      handed_off INTEGER NOT NULL DEFAULT 0,
      solved INTEGER NOT NULL DEFAULT 0,
      mark_channel_id TEXT,
      mark_id TEXT,
      button_post_id TEXT,
      judged_id TEXT,
      judged_at TEXT,
      written_id TEXT,
      summary_owed INTEGER NOT NULL DEFAULT 0,
      summary_at TEXT,
      summary_tried_at TEXT,
      summary_tries INTEGER NOT NULL DEFAULT 0,
      screen_tries INTEGER NOT NULL DEFAULT 0,
      rejected_id TEXT,
      erased_id TEXT,
      edited_id TEXT
    )
  `);

  // Discord help bot: the one question and answer saved from a thread, by a summary call. Only `in_use` is searchable.
  // `decided` is 1 while the state is the user's decision, and `decided_post_id` the thread's newest post then.
  // `reopened_thread` is 1 while a ❌ in the staff channel keeps the thread unsolved. `prior_state` and `prior_decided`
  // are what a reopening replaced, null for none. `used_user_post` is 1 when a post of the user's is a source.
  // `rewriting` is 1 while an edit of a source left it with no text. `edited_id` is the newest post when a player edited
  // a source: only a post of the user after it, or their ✅, puts the answer in use. `left_use_at` is null while in use.
  // `asker_id` is the asker of its thread, whose row can go before it.
  database.exec(`
    CREATE TABLE IF NOT EXISTS discord_saved_answers (
      id INTEGER PRIMARY KEY,
      thread_id TEXT NOT NULL UNIQUE,
      question TEXT NOT NULL,
      answer TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('in_use', 'draft', 'rejected')),
      decided INTEGER NOT NULL DEFAULT 0,
      decided_post_id TEXT,
      reopened_thread INTEGER NOT NULL DEFAULT 0,
      prior_state TEXT CHECK (prior_state IN ('in_use', 'draft')),
      prior_decided INTEGER,
      used_user_post INTEGER NOT NULL,
      vector_model TEXT,
      question_vector BLOB,
      answer_vector BLOB,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      rewriting INTEGER NOT NULL DEFAULT 0,
      edited_id TEXT,
      left_use_at TEXT,
      asker_id TEXT
    )
  `);

  // Discord help bot: the messages a saved answer was written from, with who wrote each.
  database.exec(`
    CREATE TABLE IF NOT EXISTS discord_saved_answer_posts (
      thread_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      channel_id TEXT NOT NULL,
      author_id TEXT NOT NULL,
      PRIMARY KEY (thread_id, message_id)
    )
  `);

  // Discord help bot: each saved answer's post in the staff channel. `shown` is a hash of what the post shows, null when
  // it must be edited. `written_at` is the `updated_at` of the text it shows. `must_clear` is 1 while it
  // can still show a text an edit took back. A row stays until Discord deleted the post.
  database.exec(`
    CREATE TABLE IF NOT EXISTS discord_staff_posts (
      message_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      channel_id TEXT NOT NULL,
      shown TEXT,
      written_at TEXT NOT NULL,
      must_clear INTEGER NOT NULL DEFAULT 0
    )
  `);

  // Discord help bot: when anyone last ran /forget-me. One row, with no player in it. Missed history from before
  // it is not read again, so a reconnect brings no erased message back.
  database.exec(`
    CREATE TABLE IF NOT EXISTS discord_last_forget (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      forgotten_at TEXT NOT NULL
    )
  `);

  // Discord help bot: each player who ran /ignore-me. It has no end date, and /forget-me keeps it.
  database.exec(`
    CREATE TABLE IF NOT EXISTS discord_ignored_players (
      player_id TEXT PRIMARY KEY,
      ignored_at TEXT NOT NULL
    )
  `);

  // Discord help bot: one note per player, written when a conversation ends. `covered_until` is the newest message it read.
  database.exec(`
    CREATE TABLE IF NOT EXISTS discord_notes (
      player_id TEXT PRIMARY KEY,
      note TEXT NOT NULL,
      covered_until TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);

  // Discord help bot: 👍 and 👎 ratings, one row per person and answer. `message_id` is the answer's last post, which
  // has the buttons. A row on a post without buttons is an emoji reaction, and no rating.
  database.exec(`
    CREATE TABLE IF NOT EXISTS discord_reactions (
      message_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      emoji TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (message_id, user_id, emoji)
    )
  `);

  // Discord help bot: what each answer used. `answer_id` is the answer's last post, as in `discord_reactions`. `kind`
  // `pair` is a past answer, and `source_id` its `answer_id` in `discord_pairs`. `kind` `saved` is a saved answer, and
  // `source_id` its thread. `kind` `section` is the guide section the answer linked, by its help pack id.
  database.exec(`
    CREATE TABLE IF NOT EXISTS discord_answer_sources (
      answer_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      source_id TEXT NOT NULL,
      PRIMARY KEY (answer_id, kind, source_id)
    )
  `);

  // Discord help bot: past answers, a player message with the user's reply or the bot's 👍'd answer; a gone question is null.
  database.exec(`
    CREATE TABLE IF NOT EXISTS discord_pairs (
      id INTEGER PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('user', 'bot')),
      question_id TEXT,
      answer_id TEXT NOT NULL,
      vector_model TEXT,
      question_vector BLOB,
      answer_vector BLOB,
      created_at TEXT NOT NULL,
      UNIQUE (kind, answer_id)
    )
  `);

  return tableNames(database).length > before;
};

module.exports = { name: 'tables', apply };
