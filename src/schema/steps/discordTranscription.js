const { addColumns } = require('../columns');

/** The image read's transcription of each #help message, as JSON `{ images, notRead }`; never the image (Q3). */
const apply = (database) => addColumns(database, 'discord_help_log', [['transcription', 'TEXT']]).length > 0;

module.exports = { name: 'discordTranscription', apply };
