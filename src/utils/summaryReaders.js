/** Readers the period sections share: which days have a measurement. */

const ActiveInstall = require('../models/ActiveInstall');
const Setting = require('../models/Setting');
const { HOSTED_AI, usageRetentionCutoff } = require('../config/hostedAi');
const { dayStart } = require('./summaryPeriods');

/** Each day's active installs by platform and version, null for a day before counting began. */
const buildDayReader = (from, to) => {
  const days = ActiveInstall.daysSince(from, to);
  const first = ActiveInstall.firstDay();

  return (day) => (first && day >= first ? days.get(day) || [] : null);
};

/** Each day's active installs, null for a day before counting began. */
const installReader = (from, to) => {
  const builds = buildDayReader(from, to);

  return (day) => builds(day)?.reduce((sum, row) => sum + row.count, 0) ?? null;
};

/** Whether the retention sweep can have deleted usage rows of a day, which leaves its sums unknown. */
const retentionReader = (now) => {
  const retentionDays = Setting.get(HOSTED_AI)?.retentionDays;
  if (!retentionDays) return () => false;
  const cutoff = usageRetentionCutoff(now, retentionDays);

  return (day) => dayStart(day) < cutoff;
};

module.exports = { buildDayReader, installReader, retentionReader };
