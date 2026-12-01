const { domainManifest } = require('../../common/domainManifest');
const { runStatement } = require('../utils/migrationService');

function rows(database, sql, params = []) {
    return new Promise((resolve, reject) => {
        database.all(sql, params, (error, result) => error ? reject(error) : resolve(result));
    });
}

module.exports = {
    version: 14,
    description: 'Move secret notes into private articles',

    async up(database) {
        await runStatement(database, 'ALTER TABLE entity_articles ADD COLUMN is_private INTEGER NOT NULL DEFAULT 0 CHECK(is_private IN (0, 1))');
        for (const [name, def] of Object.entries(domainManifest.entities)) {
            const columns = await rows(database, `PRAGMA table_info(${def.table})`);
            if (!columns.some((column) => column.name === 'secret_dm_notes')) continue;
            await runStatement(database, `INSERT INTO entity_articles (id, entity_type, entity_id, title, body, position, is_private)
                SELECT lower(hex(randomblob(16))), ?, parent.${def.idField}, 'Secret DM Notes', parent.secret_dm_notes,
                    COALESCE((SELECT MAX(position) + 1 FROM entity_articles
                        WHERE entity_type = ? AND entity_id = parent.${def.idField}), 0), 1
                FROM ${def.table} AS parent
                WHERE parent.secret_dm_notes IS NOT NULL AND length(trim(parent.secret_dm_notes)) > 0`, [name, name]);
            await runStatement(database, `ALTER TABLE ${def.table} DROP COLUMN secret_dm_notes`);
        }
    },
};
