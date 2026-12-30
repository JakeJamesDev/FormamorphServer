import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'fs';
import { createRequire } from 'module';
import { db } from './context.js';

const require = createRequire(import.meta.url);
const Setting = require('../src/models/Setting');
const { DISCORD_BOT, DISCORD_BOT_DEFAULT } = require('../src/config/discordBot');

/** The query that lists the Saved answers in use, or a press away from it, that may lack the user's fix. */

const QUERY = readFileSync(new URL('../docs-internal/specs/post-screening/old-answers.sql', import.meta.url), 'utf8');
const USER = '223456789012345678';
const PLAYER = '423456789012345678';
const HELP = '123456789012345678';
const AT = '2026-12-01T00:00:00.000Z';

/** A post of a thread; `channelId` is the thread unless it is a channel message. */
const post = (messageId, channelId, authorId, { screen = null, replyTo = null } = {}) => db.prepare(`
  INSERT INTO discord_help_log (message_id, channel_id, author_id, content, reply_to, created_at, screen)
  VALUES (?, ?, ?, 'text', ?, ?, ?)
`).run(messageId, channelId, authorId, replyTo, AT, screen);

/** A saved answer that cites a post of each of `cites`. */
const saved = (threadId, { state = 'in_use', decided = 0, priorState = null, priorDecided = null, cites = [USER] } = {}) => {
  db.prepare(`
    INSERT INTO discord_saved_answers (thread_id, question, answer, state, decided, prior_state, prior_decided, used_user_post, created_at, updated_at)
    VALUES (?, 'Question?', 'Answer.', ?, ?, ?, ?, 1, ?, ?)
  `).run(threadId, state, decided, priorState, priorDecided, AT, AT);
  cites.forEach((authorId, at) => db.prepare(
    'INSERT INTO discord_saved_answer_posts (thread_id, message_id, channel_id, author_id) VALUES (?, ?, ?, ?)'
  ).run(threadId, `${threadId}-${at}`, threadId, authorId));
};

const listed = () => db.prepare(QUERY).all().map((row) => [row.thread_id, row.cites_no_post_of_user, row.has_failed_or_explicit_post]);

beforeEach(() => {
  for (const table of ['discord_saved_answers', 'discord_saved_answer_posts', 'discord_help_log', 'discord_replies', 'settings']) {
    db.prepare(`DELETE FROM ${table}`).run();
  }
  Setting.set(DISCORD_BOT, { ...DISCORD_BOT_DEFAULT, userId: USER });
});

describe('the query for old answers', () => {
  it('only reads', () => {
    expect(db.prepare(QUERY).readonly).toBe(true);
  });

  it('lists an answer in use that cites no post of the user', () => {
    saved('1', { cites: [PLAYER] });
    saved('2');

    expect(listed()).toEqual([['1', 1, 0]]);
  });

  it.each([['failed'], ['explicit']])('lists an answer in use whose thread holds a %s post of the user', (screen) => {
    saved('1');
    post('11', '1', USER, { screen });
    saved('2');
    post('21', '2', PLAYER, { screen });
    post('22', '2', USER, { screen: 'clean' });

    expect(listed()).toEqual([['1', 0, 1]]);
  });

  it('finds such a post in the channel: the question, a reply to it, and a post of the thread from before it', () => {
    saved('1');
    post('1', HELP, USER, { screen: 'failed' });
    saved('2');
    post('2', HELP, PLAYER);
    post('23', HELP, USER, { screen: 'failed', replyTo: '2' });
    saved('3');
    post('31', HELP, USER, { screen: 'failed' });
    db.prepare("UPDATE discord_help_log SET thread_id = '3' WHERE message_id = '31'").run();
    saved('4');
    db.prepare("INSERT INTO discord_replies (message_id, channel_id, player_message_id, player_id, part, created_at) VALUES ('4', ?, '41', ?, 0, ?)")
      .run(HELP, PLAYER, AT);
    post('42', HELP, USER, { screen: 'explicit', replyTo: '41' });

    expect(listed().map(([id]) => id)).toEqual(['1', '2', '3', '4']);
  });

  it('lists a draft that Mark solved puts back in use, and no other draft', () => {
    saved('1', { state: 'draft', priorState: 'in_use', priorDecided: 0, cites: [PLAYER] });
    saved('2', { state: 'draft', priorState: 'draft', priorDecided: 0, cites: [PLAYER] });
    saved('3', { state: 'draft', cites: [PLAYER] });

    expect(listed()).toEqual([['1', 1, 0]]);
  });

  it('leaves out each answer the user decided on', () => {
    saved('1', { decided: 1, cites: [PLAYER] });
    saved('2', { state: 'rejected', decided: 1, priorState: 'in_use', priorDecided: 0, cites: [PLAYER] });
    saved('3', { state: 'draft', priorState: 'in_use', priorDecided: 1, cites: [PLAYER] });

    expect(listed()).toEqual([]);
  });
});
