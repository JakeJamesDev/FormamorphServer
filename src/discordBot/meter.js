const DiscordBotData = require('../models/DiscordBotData');
const DiscordHelpLog = require('../models/DiscordHelpLog');
const DiscordNote = require('../models/DiscordNote');
const DiscordUsage = require('../models/DiscordUsage');
const { ceilingPaused } = require('./ceiling');

/**
 * The meter: every Discord bot model call is a Metered call. It owns the spend gate, the model call, the failure log,
 * the usage row and who it names, and the ceiling check after the call.
 */

/** Each call role: the setting's model it uses, the usage kind it records, and its failure log line. */
const ROLES = Object.freeze({
  check: { model: 'check', kind: 'check', failed: 'the check call failed' },
  answer: { model: 'answer', kind: 'answer', failed: 'the answer call failed' },
  imageRead: { model: 'check', kind: 'check', failed: 'the image read failed' },
  note: { model: 'check', kind: 'note', failed: 'the note call failed' },
  summary: { model: 'check', kind: 'note', failed: 'a thread summary failed' }
});

/** Why the gate refused a call. */
const REFUSED = Object.freeze({
  off: 'off', paused: 'paused', unpriced: 'unpriced', noCeiling: 'noCeiling', ceiling: 'ceiling'
});

/**
 * Who a usage row names, by subject: a message while it is still logged; a player with no `/forget-me` since `since`
 * and activity left; nobody without a subject.
 */
const linkOf = (subject) => {
  if (subject?.message) {
    const { id, authorId } = subject.message;
    return DiscordHelpLog.get(id) === undefined ? { playerId: null, messageId: null } : { playerId: authorId, messageId: id };
  }
  if (subject?.player) {
    const { id, since } = subject.player;
    const isGone = DiscordBotData.isForgotten(id, since) || DiscordNote.lastActivity(id, null) === null;
    return { playerId: isGone ? null : id, messageId: null };
  }

  return { playerId: null, messageId: null };
};

/**
 * @param {Object} deps
 * @param {Function} deps.settings - Returns the current `discord_bot` value
 * @param {{ complete: Function }} deps.model - The model adapter
 * @param {Function} deps.now - Returns the current Date
 * @param {Function} deps.alert - Sends an admin alert
 * @param {Function} deps.log - Receives error lines
 */
const createMeter = ({ settings, model, now, alert, log }) => {
  /** The refusal for `roles` under `config`, or null. Can start the day's ceiling pause. */
  const refusalOf = (config, roles) => {
    if (!config.enabled) return REFUSED.off;
    if (config.paused) return REFUSED.paused;
    if (roles.some((role) => !config.prices[config.models[ROLES[role].model]])) return REFUSED.unpriced;
    if (config.dailyCeiling === null) return REFUSED.noCeiling;
    if (ceilingPaused(now(), config.dailyCeiling, alert)) return REFUSED.ceiling;

    return null;
  };

  return {
    /**
     * One model call through the gate.
     *
     * @param {Object} request - A `model.complete` request without `model`, plus:
     * @param {keyof ROLES} request.role
     * @param {{ message: { id: string, authorId: string } }|{ player: { id: string, since: string } }|null} request.subject -
     *   `since` is when the player's work started
     * @returns {Promise<{ status: 'refused', reason: string }|{ status: 'failed' }|{ status: 'done', result: Object }>}
     */
    call: async ({ role, subject, ...request }) => {
      const config = settings();
      const reason = refusalOf(config, [role]);
      if (reason) return { status: 'refused', reason };
      const modelId = config.models[ROLES[role].model];
      let result;
      try {
        result = await model.complete({ ...request, model: modelId });
      } catch (error) {
        log(`Discord bot: ${ROLES[role].failed} (${error.message}).`);
        return { status: 'failed' };
      }
      DiscordUsage.record({
        createdAt: now().toISOString(), kind: ROLES[role].kind, model: modelId, ...linkOf(subject), tokens: result.usage,
        price: config.prices[modelId]
      });
      ceilingPaused(now(), config.dailyCeiling, alert);

      return { status: 'done', result };
    },

    /**
     * Whether calls of `roles` may run now: enabled, not paused, each role's model priced, a ceiling set and not reached.
     * Makes no model call. Can start the day's ceiling pause.
     *
     * @param {(keyof ROLES)[]} [roles]
     * @returns {boolean}
     */
    probe: (roles = []) => refusalOf(settings(), roles) === null
  };
};

module.exports = { REFUSED, ROLES, createMeter };
