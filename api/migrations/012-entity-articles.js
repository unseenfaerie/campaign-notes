const { domainManifest } = require('../../common/domainManifest');
const { runStatement } = require('../utils/migrationService');

function rows(database, sql, params = []) {
    return new Promise((resolve, reject) => {
        database.all(sql, params, (error, result) => error ? reject(error) : resolve(result));
    });
}

module.exports = {
    version: 12,
    description: 'Move entity exposition into articles and add spell summaries',

    async up(database) {
        const subjects = Object.entries(domainManifest.entities).filter(([name]) => name !== 'Alias');
        const pending = await rows(database,
            "SELECT id, resource_name, proposed_changes FROM edit_proposals WHERE target_kind = 'entity' AND status = 'pending'");
        const blocked = pending.filter((proposal) => {
            const changes = JSON.parse(proposal.proposed_changes);
            return Object.hasOwn(changes, 'long_explanation') || Object.hasOwn(changes, 'establishments') ||
                (proposal.resource_name === 'Spell' && Object.hasOwn(changes, 'description'));
        });
        if (blocked.length) {
            throw new Error(`Review or revoke pending proposals affecting migrated fields before upgrading: ${blocked.map((proposal) => proposal.id).join(', ')}`);
        }

        await runStatement(database, `CREATE TABLE IF NOT EXISTS entity_articles (
            id TEXT PRIMARY KEY NOT NULL,
            entity_type TEXT NOT NULL,
            entity_id TEXT NOT NULL,
            title TEXT NOT NULL CHECK(length(trim(title)) > 0),
            body TEXT NOT NULL CHECK(length(trim(body)) > 0),
            position INTEGER NOT NULL CHECK(position >= 0)
        )`);
        await runStatement(database,
            'CREATE INDEX IF NOT EXISTS idx_entity_articles_parent ON entity_articles(entity_type, entity_id, position)');

        const parentChecks = subjects.map(([name, def]) =>
            `(NEW.entity_type = '${name}' AND EXISTS (SELECT 1 FROM ${def.table} WHERE ${def.idField} = NEW.entity_id))`
        ).join(' OR ');
        for (const operation of ['INSERT', 'UPDATE']) {
            await runStatement(database, `CREATE TRIGGER IF NOT EXISTS entity_articles_parent_${operation.toLowerCase()}
                BEFORE ${operation} ON entity_articles WHEN NOT (${parentChecks})
                BEGIN SELECT RAISE(ABORT, 'Article parent does not exist'); END`);
        }
        for (const [name, def] of subjects) {
            await runStatement(database, `CREATE TRIGGER IF NOT EXISTS entity_articles_delete_${def.table}
                AFTER DELETE ON ${def.table}
                BEGIN DELETE FROM entity_articles WHERE entity_type = '${name}' AND entity_id = OLD.${def.idField}; END`);
            await runStatement(database, `CREATE TRIGGER IF NOT EXISTS entity_articles_parent_id_${def.table}
                BEFORE UPDATE OF ${def.idField} ON ${def.table}
                WHEN OLD.${def.idField} <> NEW.${def.idField} AND EXISTS (
                    SELECT 1 FROM entity_articles WHERE entity_type = '${name}' AND entity_id = OLD.${def.idField}
                )
                BEGIN SELECT RAISE(ABORT, 'Cannot change an article parent ID'); END`);

            const columns = await rows(database, `PRAGMA table_info(${def.table})`);
            const names = new Set(columns.map((column) => column.name));
            for (const [field, title, position] of [
                ['long_explanation', 'Long Explanation', 0],
                ['establishments', 'Establishments', 1],
            ]) {
                if (!names.has(field)) continue;
                await runStatement(database, `INSERT INTO entity_articles (id, entity_type, entity_id, title, body, position)
                    SELECT lower(hex(randomblob(16))), ?, ${def.idField}, ?, ${field}, ?
                    FROM ${def.table} WHERE ${field} IS NOT NULL AND length(trim(${field})) > 0`,
                [name, title, position]);
                await runStatement(database, `ALTER TABLE ${def.table} DROP COLUMN ${field}`);
            }
        }

        const spellColumns = new Set((await rows(database, 'PRAGMA table_info(spells)')).map((column) => column.name));
        if (spellColumns.has('description')) {
            await runStatement(database, 'ALTER TABLE spells RENAME COLUMN description TO details');
        }
        if (!spellColumns.has('short_description')) {
            await runStatement(database, "ALTER TABLE spells ADD COLUMN short_description TEXT NOT NULL DEFAULT '[Summary needed]'");
        }
    },
};
