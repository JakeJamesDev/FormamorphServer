/** The UTC days a period section of a Summary covers. Opens no database, so the script checks its flags first. */

const { DAY_MS, utcDay } = require('../config/time');

/** The day `count` days after `day`, or before it for a negative count. */
const shiftDay = (day, count) => utcDay(new Date(Date.parse(day) + count * DAY_MS));

/** The first instant of a UTC day. */
const dayStart = (day) => `${day}T00:00:00.000Z`;

/** The `count` days that end on `endDay`, oldest first. */
const daysEnding = (endDay, count) => Array.from({ length: count }, (_, index) => shiftDay(endDay, index - count + 1));

/** The `length` days that end on `endDay`, and the `length` days before them, each as `{ from, to }`. */
const weeksEnding = (endDay, length) => ({
  week: { from: shiftDay(endDay, 1 - length), to: endDay },
  weekBefore: { from: shiftDay(endDay, 1 - 2 * length), to: shiftDay(endDay, -length) }
});

/** The last full UTC day before `now`. */
const lastFullDay = (now) => shiftDay(utcDay(now), -1);

/** Whether `value` is a real `YYYY-MM-DD` day that has fully passed at `now`. */
const isPastDay = (value, now) =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && shiftDay(value, 0) === value && value < utcDay(now);

/** The mean of the values that were measured, or null when none was. */
const meanOf = (values) => {
  const measured = values.filter((value) => value !== null);
  return measured.length ? measured.reduce((sum, value) => sum + value, 0) / measured.length : null;
};

module.exports = { shiftDay, dayStart, daysEnding, weeksEnding, lastFullDay, isPastDay, meanOf };
