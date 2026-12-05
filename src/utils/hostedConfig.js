const Setting = require('../models/Setting');
const {
  HOSTED_AI, TIER_KEYS, MICROS_PER_DOLLAR, upstreamUrl, upstreamKey, userSecret, isPlainObject, warnThresholdsOf, breakdownThresholdOf
} = require('../config/hostedAi');

const isPrice = (value) => typeof value === 'number' && value >= 0;

/**
 * The model and limits for a tier, or null when the proxy is not configured to send anything.
 *
 * A turn's later calls pass the model its first call ran on, so a model switch applies to the next admitted
 * turn only. A model dropped from the approved list since falls back to the active one.
 * A model without prompt and completion prices counts as unconfigured: no reservation, no budget.
 */
const activeConfig = (tier, turnModel = null) => {
  if (!TIER_KEYS.includes(tier)) return null;
  const settings = Setting.get(HOSTED_AI);
  if (!settings || !Array.isArray(settings.models)) return null;

  const entry = settings.models.find((model) => model.id === turnModel)
    || settings.models.find((model) => model.id === settings.activeModel);
  if (!entry || !settings.maxTokensCap || !settings.idleLimitSeconds) return null;
  if (!isPrice(entry.prices?.prompt) || !isPrice(entry.prices?.completion)) return null;
  if (!settings.tokenRatio || !Number.isInteger(settings.tokenMargin)) return null;
  if (!settings.turnLimitSeconds || !settings.turnCallCap) return null;
  if (!settings.parallelLimit || !settings.perMinuteLimit || !(settings.dailyCeiling > 0)) return null;
  const limits = isPlainObject(settings.tiers) && Object.hasOwn(settings.tiers, tier) ? settings.tiers[tier] : null;
  if (!isPlainObject(limits)) return null;
  if (!upstreamUrl() || !upstreamKey() || !userSecret()) return null;

  return {
    entry,
    limits,
    maxTokensCap: settings.maxTokensCap,
    idleMs: settings.idleLimitSeconds * 1000,
    ratio: settings.tokenRatio,
    margin: settings.tokenMargin,
    turnLimitSeconds: settings.turnLimitSeconds,
    turnLimitMs: settings.turnLimitSeconds * 1000,
    turnCallCap: settings.turnCallCap,
    warnThresholds: warnThresholdsOf(settings),
    breakdownThreshold: breakdownThresholdOf(settings),
    turnSample: settings.turnSample || null,
    parallelLimit: settings.parallelLimit,
    perMinuteLimit: settings.perMinuteLimit,
    ceilingMicros: Math.round(settings.dailyCeiling * MICROS_PER_DOLLAR)
  };
};

/** The characters the window estimate counts: messages and tool schemas, as sent upstream. */
const promptChars = (body) => JSON.stringify(body.messages).length + (body.tools ? JSON.stringify(body.tools).length : 0);

module.exports = { activeConfig, promptChars };
