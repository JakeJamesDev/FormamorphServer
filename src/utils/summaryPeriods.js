/** The UTC days a period section of a Summary covers. Opens no database, so the script checks its flags first. */

const { DAY_MS, utcDay } = require('../config/time');

/** The day `count` days after `day`, or before it for a negative count. */
const shiftDay = (day, count) => utcDay(new Date(Date.parse(day) + count * DAY_MS));

/** The first instant of a UTC day. */
const dayStart = (day) => `${day}T00:00:00.000Z`;

/** The `count` days that end on `endDay`, oldest first. */
const daysEnding = (endDay, count) => Array.from({ length: count }, (_, index) => shiftDay(endDay, index - count + 1));

/** Every day from `from` to `to`, inclusive, oldest first. */
const daysIn = ({ from, to }) => daysEnding(to, (Date.parse(to) - Date.parse(from)) / DAY_MS + 1);

/** The first recorded day inside a range, or null when recording began after it or never. */
const recordedFromIn = ({ from, to }, firstDay) => {
  if (!firstDay || firstDay > to) return null;

  return firstDay > from ? firstDay : from;
};

/** The `length` days that end on `endDay`, and the `length` days before them, each as `{ from, to }`. */
const weeksEnding = (endDay, length) => ({
  week: { from: shiftDay(endDay, 1 - length), to: endDay },
  weekBefore: { from: shiftDay(endDay, 1 - 2 * length), to: shiftDay(endDay, -length) }
});

/** The last day of a `YYYY-MM` month. */
const monthEnd = (month) => utcDay(new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)));

/** The `YYYY-MM` month `count` months before a `YYYY-MM` month. */
const monthBefore = (month, count) => utcDay(new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1 - count, 1))).slice(0, 7);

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

/** The median of the values that were measured, or null when none was. */
const medianOf = (values) => {
  const measured = values.filter((value) => value !== null).sort((a, b) => a - b);
  if (!measured.length) return null;
  const middle = Math.floor(measured.length / 2);
  return measured.length % 2 ? measured[middle] : (measured[middle - 1] + measured[middle]) / 2;
};

module.exports = {
  shiftDay, dayStart, daysEnding, daysIn, recordedFromIn, weeksEnding, monthEnd, monthBefore, lastFullDay, isPastDay, meanOf, medianOf
};
