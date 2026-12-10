#!/usr/bin/env node

require('../config/loadEnv');
const { DISCORD_BOT, missingEnvKeys } = require('../config/discordBot');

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

const main = async () => {
  await waitForSchema(db);

  const helpPack = createHelpPackSync({
    store: fileStore(DISCORD_BOT_DIR),
    token: () => Setting.get(DISCORD_BOT).githubToken
  });
  console.log(helpPack.ready()
    ? `Help pack: ${helpPack.current().tag} from disk.`
    : 'Help pack: none yet.');
  const stopSync = startHelpPackSync(helpPack);

  const shutdown = () => {
    stopSync();
    db.close();
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
};

main().catch((error) => {
  console.error('Discord bot: failed to start:', error);
  process.exit(1);
});
