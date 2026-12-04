const Setting = require('../models/Setting');
const { REFUSAL_ALERT_LEVEL } = require('../config/refusalAlert');
const { MINUTE_MS } = require('../config/time');
const { alertAdmins } = require('./hostedAlerts');

/** Per network: refusal times inside the window (at most count + 1), whether it alerted, when its count fell under. */
let networks = new Map();

/** The level the state was built under, as JSON, so a change drops the state. */
let levelKey = 'null';

/** That level's window, or 0 while it is off. */
let windowMs = 0;

const reset = (key, level) => {
  networks = new Map();
  levelKey = key;
  windowMs = level ? level.windowMinutes * MINUTE_MS : 0;
};

const armed = (state, now) => !state.alerted || now - state.overUntil >= windowMs;

/**
 * Drop each network idle for a full window, once it would arm again anyway. Runs on the counter's minute flush.
 *
 * @param {number} [now] - Epoch milliseconds
 */
const sweepRefusalAlert = (now = Date.now()) => {
  for (const [network, state] of networks) {
    if (now - state.lastAt >= windowMs && armed(state, now)) networks.delete(network);
  }
};

const send = ({ count, windowMinutes }) => {
  void alertAdmins({
    subject: 'Refused requests: one network passed the alert level',
    body: `One network made more than ${count} refused requests within ${windowMinutes} minutes.`
  });
};

/**
 * Note one refused request from a network. Sends the alert when the network passes the level, once per run.
 * State lives in memory only, so no hash is stored for it.
 *
 * @param {string} network - The network's hash
 * @param {number} [now] - Epoch milliseconds
 */
const noteRefusal = (network, now = Date.now()) => {
  const level = Setting.get(REFUSAL_ALERT_LEVEL);
  const key = JSON.stringify(level ?? null);
  if (key !== levelKey) reset(key, level);
  if (!level) return;

  let state = networks.get(network);
  if (!state) {
    state = { times: [], alerted: false, overUntil: 0, lastAt: now };
    networks.set(network, state);
  }
  state.lastAt = now;

  const { times } = state;
  times.push(now);
  while (times.length && now - times[0] >= windowMs) times.shift();
  if (times.length > level.count + 1) times.splice(0, times.length - (level.count + 1));

  if (armed(state, now)) state.alerted = false;
  if (times.length <= level.count) return;

  // Over until the oldest of the last count + 1 leaves the window.
  state.overUntil = times[0] + windowMs;
  if (state.alerted) return;
  state.alerted = true;
  send(level);
};

/** How many networks the alert holds state for. For tests of the memory bound. */
const trackedNetworks = () => networks.size;

module.exports = { noteRefusal, sweepRefusalAlert, trackedNetworks };
