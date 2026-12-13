const { domainManifest } = require('../../common/domainManifest');
const { runStatement } = require('../utils/migrationService');

function rows(database, sql) {
    return new Promise((resolve, reject) => {
        database.all(sql, (error, result) => error ? reject(error) : resolve(result));
    });
}

module.exports = {
    version: 15,
    description: 'Add classes and character class levels',

    async up(database) {
        const pending = await rows(database,
            "SELECT id, proposed_changes FROM edit_proposals WHERE target_kind = 'entity' AND resource_name = 'Character' AND status = 'pending'");
        const blocked = pending.filter((proposal) => {
            const changes = JSON.parse(proposal.proposed_changes);
            return Object.hasOwn(changes, 'class') || Object.hasOwn(changes, 'level');
        });
        if (blocked.length) {
            throw new Error(`Review or revoke pending character class or level proposals before upgrading: ${blocked.map((proposal) => proposal.id).join(', ')}`);
        }

        const columns = await rows(database, 'PRAGMA table_info(characters)');
        for (const field of ['class', 'level']) {
            if (columns.some((column) => column.name === field)) {
                await runStatement(database, `ALTER TABLE characters DROP COLUMN ${field}`);
            }
        }

        const subjects = Object.entries(domainManifest.entities).filter(([name]) => name !== 'Alias');
        const parentChecks = subjects.map(([name, def]) =>
            `(NEW.entity_type = '${name}' AND EXISTS (SELECT 1 FROM ${def.table} WHERE ${def.idField} = NEW.entity_id))`
        ).join(' OR ');
        for (const operation of ['INSERT', 'UPDATE']) {
            await runStatement(database, `DROP TRIGGER IF EXISTS entity_articles_parent_${operation.toLowerCase()}`);
            await runStatement(database, `CREATE TRIGGER entity_articles_parent_${operation.toLowerCase()}
                BEFORE ${operation} ON entity_articles WHEN NOT (${parentChecks})
                BEGIN SELECT RAISE(ABORT, 'Article parent does not exist'); END`);
        }
        await runStatement(database, `CREATE TRIGGER IF NOT EXISTS entity_articles_delete_classes
            AFTER DELETE ON classes BEGIN DELETE FROM entity_articles WHERE entity_type = 'Class' AND entity_id = OLD.id; END`);
        await runStatement(database, `CREATE TRIGGER IF NOT EXISTS entity_articles_parent_id_classes
            BEFORE UPDATE OF id ON classes
            WHEN OLD.id <> NEW.id AND EXISTS (SELECT 1 FROM entity_articles WHERE entity_type = 'Class' AND entity_id = OLD.id)
            BEGIN SELECT RAISE(ABORT, 'Cannot change an article parent ID'); END`);
    },
};
