const { runStatement } = require('../utils/migrationService');

module.exports = {
    version: 13,
    description: 'Track edits independently for each entity article',

    async up(database) {
        await runStatement(database, 'ALTER TABLE entity_articles ADD COLUMN last_edited_by TEXT');
        await runStatement(database, 'ALTER TABLE entity_articles ADD COLUMN last_edited_at TEXT');
    },
};
