/**
 * The **Refusal alert**: admins hear when one network makes more refused requests than the level allows
 * within the level's window. Not a **Burst**, which belongs to likes.
 */

/** Admin-only: `{ count, windowMinutes }`, or null for off. */
const REFUSAL_ALERT_LEVEL = 'refusal_alert_level';

const COUNT_BOUNDS = Object.freeze({ min: 1, max: 100000 });

/** A day. */
const WINDOW_MINUTES_BOUNDS = Object.freeze({ min: 1, max: 24 * 60 });

const MEMBERS = ['count', 'windowMinutes'];

const inBounds = (value, { min, max }) => Number.isInteger(value) && value >= min && value <= max;

/**
 * @param {*} value - The value a write would store
 * @returns {string|null} The problem, or null when it can be stored
 */
const validateRefusalAlertLevel = (value) => {
  if (value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) {
    return 'The refusal alert level must be null or { count, windowMinutes }';
  }
  if (Object.keys(value).some((key) => !MEMBERS.includes(key))) {
    return 'The refusal alert level holds only count and windowMinutes';
  }
  if (value.count === undefined || value.windowMinutes === undefined) {
    return 'The refusal alert level needs both a count and a window';
  }
  if (!inBounds(value.count, COUNT_BOUNDS)) {
    return `The refusal alert count must be a whole number from ${COUNT_BOUNDS.min} to ${COUNT_BOUNDS.max}`;
  }
  if (!inBounds(value.windowMinutes, WINDOW_MINUTES_BOUNDS)) {
    return `The refusal alert window must be a whole number of minutes from ${WINDOW_MINUTES_BOUNDS.min} to ${WINDOW_MINUTES_BOUNDS.max}`;
  }

  return null;
};

module.exports = { REFUSAL_ALERT_LEVEL, validateRefusalAlertLevel };
