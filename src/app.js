const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const morgan = require('morgan');
const { errorHandler } = require('./middleware/error');
const { readClient, requireClientVersion } = require('./middleware/clientVersion');
const { CLIENT_HEADER_NAME } = require('./config/clientVersion');
const { FORMATS_HEADER_NAME } = require('./config/contentFormats');
const { INSTALL_HEADER_NAME } = require('./config/anonymousLikes');
const { SETTINGS_PATH } = require('./config/settings');
const { CONTENT_SIZE_HEADER } = require('./config/contentSizeHeader');
const { HOSTED_AI_PATH, TURN_HEADER, USAGE_HEADER, PROMPT_TYPE_HEADER, isHostedAiPath } = require('./config/hostedAi');
const { GLOBAL_WINDOW_MS, GLOBAL_LIMIT, IMAGE_LIMIT, isImagePath } = require('./config/globalRateLimit');
const { clientIpKeyGenerator } = require('./utils/rateLimitKey');
const { requestLoggers } = require('./utils/requestLog');
const { countRefusedRequests } = require('./utils/refusedRequests');

// Import routes
const authRoutes = require('./routes/auth');
const userRoutes = require('./routes/users');
const worldRoutes = require('./routes/worlds');
const commentRoutes = require('./routes/comments');
const thumbnailRoutes = require('./routes/thumbnails');
const avatarRoutes = require('./routes/avatars');
const messageRoutes = require('./routes/messages');
const policyRoutes = require('./routes/policies');
const feedbackRoutes = require('./routes/feedback');
const auditRoutes = require('./routes/audit');
const reportRoutes = require('./routes/reports');
const addressPauseRoutes = require('./routes/addressPauses');
const reviewRoutes = require('./routes/reviews');
const corefContributionRoutes = require('./routes/corefContributions');
const translationRoutes = require('./routes/translations');
const eventRoutes = require('./routes/events');
const eventPosterRoutes = require('./routes/eventPosters');
const settingsRoutes = require('./routes/settings');
const patreonRoutes = require('./routes/patreon');
const mailRoutes = require('./routes/mail');
const storageRoutes = require('./routes/storage');
const supporterContentRoutes = require('./routes/supporterContent');
const hostedAiRoutes = require('./routes/hostedAi');
const funnelRoutes = require('./routes/funnel');
const activeInstallRoutes = require('./routes/activeInstalls');

const app = express();

// Caddy reaches this origin from loopback; trust only that hop so `req.ip` / `req.protocol` come from
// the proxy without letting a direct client spoof `X-Forwarded-For`.
app.set('trust proxy', 'loopback');

// Security headers
app.use(helmet());

// Middleware
app.use(cors({
  origin: '*',
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  // If-None-Match so a browser can ask the catalog whether its copy is still current; ETag so it can
  // read the answer back; the client header so a browser build can say which version it is; the install
  // header so a guest can press the heart; the turn header both ways, for Formamorph AI. A preflight
  // refuses a header it was not told to allow, and a cross-origin fetch cannot see a response header it
  // was not told to expose.
  allowedHeaders: ['Content-Type', 'Authorization', 'If-None-Match', CLIENT_HEADER_NAME, FORMATS_HEADER_NAME, INSTALL_HEADER_NAME, TURN_HEADER, PROMPT_TYPE_HEADER],
  exposedHeaders: ['ETag', 'Retry-After', TURN_HEADER, USAGE_HEADER, CONTENT_SIZE_HEADER]
}));
// Ahead of the global rate limits, so their 429s are counted too.
app.use(countRefusedRequests);

// Loose global rate limits (auth routes add a tighter one). After CORS, so a browser can read the 429.
const globalLimiter = (limit, skip) => rateLimit({
  windowMs: GLOBAL_WINDOW_MS,
  limit,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: clientIpKeyGenerator,
  skip
});
app.use(globalLimiter(IMAGE_LIMIT, (req) => !isImagePath(req.path)));
// The hosted proxy is exempt: its limits are per account, and every turn sends several calls.
app.use(globalLimiter(GLOBAL_LIMIT, (req) => isImagePath(req.path) || isHostedAiPath(req.path)));

// urlencoded only acts on form posts (world uploads are JSON), so a tight cap here is safe
app.use(express.urlencoded({ extended: false, limit: '100kb' }));

// Which build is asking, read before the logger so every line carries it, and before the routes so the
// gate below can compare it. Both are cheap and neither refuses anything on its own.
app.use(readClient);
morgan.token('client', (req) => `${req.client.platform}/${req.client.version}`);
// Morgan's own `dev` format cannot be extended, so this is that format written out with the build on the
// end. What it loses is the status coloring, which is escape codes in a journal nobody reads in a tty.
app.use(requestLoggers());

// Refuse a build below the minimum its route carries. The map is empty until staff write one, so this
// changes nothing on a server nobody has configured.
app.use(requireClientVersion);

// JSON bodies are parsed per route-group: only world create/update accept the large
// 120MB payload (see routes/worlds.js); everything else is capped tight to blunt payload DoS.
const smallJson = express.json({ limit: '100kb' });

// Routes
app.use('/api/auth', smallJson, authRoutes);
// Users mounts its own parsers per route: an avatar is a base64 image, which is larger than the
// 100kb everything else here is capped at (see routes/users.js).
app.use('/api/users', userRoutes);
app.use('/api/worlds', worldRoutes);
app.use('/api/comments', smallJson, commentRoutes);
app.use('/api/messages', smallJson, messageRoutes);
app.use('/api/policies', smallJson, policyRoutes);
app.use('/api/feedback', smallJson, feedbackRoutes);
app.use('/api/audit', smallJson, auditRoutes);
app.use('/api/reports', smallJson, reportRoutes);
app.use('/api/address-pauses', addressPauseRoutes);
app.use('/api/reviews', smallJson, reviewRoutes);
app.use('/api/coref-contributions', smallJson, corefContributionRoutes);
// Parses its own bodies: a catalog snapshot is larger than the 100kb cap (see routes/translations.js).
app.use('/api/translations', translationRoutes);
// Events mount their own parsers per route: an event's poster arrives as a base64 image, which is
// larger than the 100kb everything else here is capped at (see routes/events.js).
app.use('/api/events', eventRoutes);
app.use(SETTINGS_PATH, smallJson, settingsRoutes);
app.use('/api/thumbnails', thumbnailRoutes);
app.use('/api/avatars', avatarRoutes);
app.use('/api/event-posters', eventPosterRoutes);
app.use('/api/patreon', patreonRoutes);
app.use('/api/mail', mailRoutes);
app.use('/api/storage', storageRoutes);
app.use('/api/supporter-content', supporterContentRoutes);
// Parses its own body with a limit sized for the largest window, and answers its own errors so no
// request body reaches the log (see routes/hostedAi.js).
app.use(HOSTED_AI_PATH, hostedAiRoutes);
app.use('/api/funnel', funnelRoutes);
app.use('/api/active-installs', activeInstallRoutes);

// Base route
app.get('/', (req, res) => {
  res.json({ message: 'Welcome to Exotic Dangerous World Workshop Server' });
});

// Error handling middleware
app.use(errorHandler);

module.exports = app;
