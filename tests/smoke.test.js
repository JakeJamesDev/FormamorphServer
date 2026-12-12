import { describe, it, expect } from 'vitest';
import path from 'path';
import { db, app, request, paths } from './context.js';

// Proves the harness itself before anything relies on it: the native better-sqlite3 addon loads under
// vitest, the database is in-memory and schema'd, storage points at scratch, and supertest can drive the
// real Express app without binding a port.
describe('harness', () => {
  it('runs against an in-memory database, not the real file', () => {
    expect(paths.DB_PATH).toBe(':memory:');
  });

  it('points storage at a scratch directory, not the source tree', () => {
    expect(paths.WORLDS_DIR).not.toContain(`src${path.sep}storage`);
  });

  it('loads the native better-sqlite3 addon and has the schema', () => {
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
      .all()
      .map((r) => r.name);
    expect(tables).toEqual([
      'account_tokens', 'active_install_days', 'active_install_keys', 'active_install_language_totals', 'active_install_totals', 'address_blocks', 'agreement_acceptances', 'anonymous_likes', 'audit_log', 'comments', 'coref_contributions', 'discord_answer_sources', 'discord_ceiling_pause', 'discord_help_log', 'discord_ignored_players', 'discord_last_forget', 'discord_limit_counts', 'discord_notes', 'discord_pairs', 'discord_reactions', 'discord_replies', 'discord_saved_answer_posts', 'discord_saved_answers', 'discord_staff_posts', 'discord_threads', 'discord_usage', 'event_placements', 'events', 'feedback', 'feedback_comments', 'feedback_mentions', 'feedback_reads',
      'feedback_sequence', 'feedback_votes', 'follows', 'funnel_totals', 'hidden_gem_picks', 'hidden_gem_rotations', 'hosted_grants', 'hosted_pause', 'hosted_provider_spend', 'hosted_refusals', 'hosted_usage', 'hosted_warning_acks', 'install_claims', 'listing_compatibility', 'listing_dependencies', 'mail_log', 'message_states', 'messages',
      'patreon_links', 'patreon_pending_links', 'pending_updates', 'policies', 'policy_acceptances', 'refused_requests', 'reports', 'settings', 'signals', 'storage_days', 'supporter_schedule', 'supporter_totals', 'tier_changes', 'translation_blocks', 'translation_corrections', 'translation_credits', 'translation_flags', 'translation_languages', 'translation_reviewers', 'translation_snapshots', 'translation_strings', 'translation_votes', 'users', 'watermark_marks', 'world_changelog', 'world_download_days', 'world_likes', 'world_mark_picks', 'worlds'
    ]);
  });

  it('gives tests the same database the app writes to', () => {
    // The bug this guards: an ESM import of `config/db` yields a second connection, so the app's writes
    // land in a database the assertions never see.
    db.prepare("INSERT INTO users (id, username, password) VALUES ('u-probe','probe','x')").run();
    const viaApp = require('module')
      .createRequire(import.meta.url)('../src/config/db')
      .prepare('SELECT username FROM users WHERE id = ?')
      .get('u-probe');
    expect(viaApp?.username).toBe('probe');
  });

  it('serves the real Express app through supertest', async () => {
    const res = await request(app).get('/');
    expect(res.status).toBe(200);
  });
});
