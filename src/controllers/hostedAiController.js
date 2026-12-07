const HostedRefusal = require('../models/HostedRefusal');
const {
  TURN_HEADER, USAGE_HEADER, REFUSALS, refusalBody, PROMPT_TYPE_HEADER, promptTypeOf
} = require('../config/hostedAi');
const { fetchProvider } = require('../utils/hostedUpstream');
const { runCall } = require('../utils/hostedCall');
const { ageConfirmed, entitlement, unconfirmedTier } = require('../utils/hostedState');
const { pauseState, liftPause } = require('../utils/hostedPause');
const AuditLog = require('../models/AuditLog');
const { recordedVersion } = require('../config/clientVersion');

/**
 * The Formamorph AI proxy.
 *
 * Nothing here logs: request and upstream bodies hold player text, and an error object can carry either.
 */

/**
 * Answer a refusal and count it on its Refusal total. `upstream_error` is a provider failure, not a refusal.
 * A failed count never changes the answer. Only a window refusal keeps its prompt type.
 */
const refuse = (req, res, code, extra = {}) => {
  if (code !== 'upstream_error') {
    try {
      const promptType = code === 'window_exceeded' ? promptTypeOf(req.get(PROMPT_TYPE_HEADER)) : null;
      HostedRefusal.record({
        userId: req.user.id, subject: req.hosted?.subject, tier: req.hosted?.tier, code, promptType, at: new Date()
      });
    } catch (error) {
      // A database error carries no player text.
      console.error('Hosted refusal record failed:', error);
    }
  }
  return res.status(REFUSALS[code].status).json({ ...refusalBody(code), ...extra });
};

/**
 * Refuse an account that has not passed the age gate or holds no entitled tier, by pledge or grant.
 *
 * Sets `req.hosted` with the spend subject and tier for the proxy.
 */
exports.admit = (req, res, next) => {
  if (!ageConfirmed(req.user.id)) return refuse(req, res, 'age_gate_required');

  const owned = entitlement(req.user.id);
  if (!owned) return refuse(req, res, unconfirmedTier(req.user.id) ? 'pledge_unconfirmed' : 'not_entitled');

  req.hosted = { subject: owned.subject, tier: owned.tier };
  return next();
};

/**
 * Answer an error from the route's own middleware, without logging it. A parse error carries the raw body.
 */
exports.routeError = (err, req, res, _next) => {
  if (res.headersSent) return res.end();
  if (err && (err.type === 'entity.parse.failed' || err.type === 'entity.too.large')) {
    return refuse(req, res, 'invalid_request');
  }
  return res.status(500).json({ success: false, error: 'Server Error' });
};

/** End a started stream with one SSE error event. */
const endWithErrorEvent = (res) => {
  if (!res.writableEnded) {
    res.end(`event: error\ndata: ${JSON.stringify(refusalBody('upstream_error'))}\n\n`);
  }
};

/** Resolve once a full socket buffer drains, or the client leaves. */
const drained = (res) => new Promise((resolve) => {
  const done = () => {
    res.off('drain', done);
    res.off('close', done);
    resolve();
  };
  res.on('drain', done);
  res.on('close', done);
});

/**
 * Forward one chat completion through the Call module and answer with its outcome.
 *
 * Until the Call is admitted, only the response's status and JSON reply are used.
 * A client disconnect after admission fires the Call's signal.
 */
exports.proxy = async (req, res) => {
  const clientLeft = new AbortController();
  const openStream = () => {
    if (res.headersSent) return;
    res.status(200);
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.flushHeaders();
  };
  const reply = {
    admitted: (turnId) => {
      res.set(TURN_HEADER, turnId);
      res.on('close', () => {
        if (res.writableFinished) return;
        clientLeft.abort();
      });
    },
    write: (text) => {
      openStream();
      return res.write(text) ? undefined : drained(res);
    }
  };

  // The catch covers reading the request and answering the outcome; `runCall` never rejects.
  try {
    const outcome = await runCall({
      userId: req.user.id,
      subject: req.hosted.subject,
      tier: req.hosted.tier,
      turnId: req.get(TURN_HEADER) || null,
      promptType: promptTypeOf(req.get(PROMPT_TYPE_HEADER)),
      clientVersion: recordedVersion(req.client),
      body: req.body,
      signal: clientLeft.signal
    }, reply, fetchProvider);

    switch (outcome.kind) {
      case 'refusal':
        return refuse(req, res, outcome.code, outcome.extra);
      case 'whole':
        if (outcome.usage) res.set(USAGE_HEADER, JSON.stringify(outcome.usage));
        return res.status(200).type('application/json').send(outcome.body);
      case 'streamed':
        openStream();
        return res.end();
      case 'broken':
        return endWithErrorEvent(res);
      case 'aborted':
      default:
        return undefined;
    }
  } catch {
    if (res.headersSent) return endWithErrorEvent(res);
    return refuse(req, res, 'upstream_error');
  }
};

/**
 * @desc    Read today's Formamorph AI pause
 * @route   GET /api/hosted-ai/pause
 * @access  Private/Staff
 */
exports.getPause = (_req, res, next) => {
  try {
    res.status(200).json({ success: true, data: pauseState(new Date()) });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Lift today's Formamorph AI pause until 00:00 UTC
 * @route   POST /api/hosted-ai/pause/lift
 * @access  Private/Admin
 */
exports.liftPause = (req, res, next) => {
  try {
    const now = new Date();
    if (!liftPause(now, req.user.id)) {
      return res.status(409).json({ success: false, error: 'Formamorph AI is not paused' });
    }
    AuditLog.tryRecord({ action: 'hosted_pause_lifted', actor: req.user });

    return res.status(200).json({ success: true, data: pauseState(now) });
  } catch (error) {
    return next(error);
  }
};
