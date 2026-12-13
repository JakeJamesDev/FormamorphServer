#!/usr/bin/env node

require('../config/loadEnv');
const { DISCORD_BOT, missingEnvKeys, validateDiscordBot } = require('../config/discordBot');

// Before the database opens: a bad deploy should say what it lacks, not fail later at the first call.
const missing = missingEnvKeys();
if (missing.length > 0) {
  console.error(`Discord bot: refusing to start, ${missing.join(' and ')} ${missing.length === 1 ? 'is' : 'are'} not set.`);
  process.exit(1);
}

const db = require('../config/db');
const Setting = require('../models/Setting');
const { DISCORD_BOT_DIR } = require('../config/paths');
const { waitForSchema } = require('./schemaWait');
const { fileStore, createHelpPackSync, startHelpPackSync } = require('./helpPackSync');
const { createBotCore } = require('./core');
const { createAnthropicModel } = require('./anthropicModel');
const { createQueryEmbedder } = require('./queryEmbedder');
const { alertAdmins } = require('../utils/hostedAlerts');
const { hourly } = require('../utils/hourly');

const main = async () => {
  await waitForSchema(db);

  const helpPack = createHelpPackSync({
    store: fileStore(DISCORD_BOT_DIR),
    token: () => Setting.get(DISCORD_BOT).githubToken
  });
  console.log(helpPack.ready()
    ? `Help pack: ${helpPack.current().tag} from disk.`
    : 'Help pack: none yet.');
  let stopSync = () => {};
  let disconnect = () => {};
  let stopNotes = () => {};
  let stopScreen = () => {};

  const shutdown = () => {
    stopSync();
    stopNotes();
    stopScreen();
    void disconnect();
    db.close();
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);

  const settings = () => Setting.get(DISCORD_BOT);
  const core = createBotCore({
    settings,
    writeSettings: (value) => {
      const problem = validateDiscordBot(value);
      if (problem) throw new Error(problem);
      Setting.set(DISCORD_BOT, value);
    },
    helpPack: () => helpPack.current()?.pack ?? null,
    model: createAnthropicModel({ apiKey: process.env.ANTHROPIC_API_KEY }),
    embedder: createQueryEmbedder({ dir: DISCORD_BOT_DIR }),
    alert: alertAdmins
  });
  // Conversations that ended while the bot was down get their note now; open ones when they go quiet.
  core.restoreNotes();
  stopNotes = core.stop;
  const packModel = () => (helpPack.ready() ? String(helpPack.current().pack.model) : null);
  await core.openModel(packModel());
  const followModel = () => core.followModel(packModel())
    .catch((error) => console.error(`Discord bot: the query model change failed (${error.message}).`));
  stopSync = startHelpPackSync(helpPack, { onSync: followModel });
  const screen = () => core.screenPastAnswers()
    .catch((error) => console.error(`Discord bot: past-answer checks failed (${error.message}).`));
  void screen();
  const screenTimer = hourly(screen);
  stopScreen = () => clearInterval(screenTimer);
  // Loaded here, after the schema wait, so a bot still waiting holds no gateway library.
  const { startGateway } = require('./gateway');
  disconnect = await startGateway({ core, token: process.env.DISCORD_BOT_TOKEN, settings });
};

main().catch((error) => {
  console.error('Discord bot: failed to start:', error);
  process.exit(1);
});
