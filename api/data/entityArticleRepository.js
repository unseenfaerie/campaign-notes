const sqlite3 = require('sqlite3');
const { db } = require('./db');
const { validateArticles } = require('../../common/entityArticles');

function run(database, sql, params = []) {
    return new Promise((resolve, reject) => {
        database.run(sql, params, function (error) {
            if (error) reject(error);
            else resolve({ changes: this.changes });
        });
    });
}

function all(database, sql, params = []) {
    return new Promise((resolve, reject) => {
        database.all(sql, params, (error, rows) => error ? reject(error) : resolve(rows));
    });
}

async function getArticles(entityType, entityId, database = db) {
    return all(database, `SELECT id, title, body FROM entity_articles
        WHERE entity_type = ? AND entity_id = ? ORDER BY position, id`, [entityType, entityId]);
}

async function replaceArticles(database, entityType, entityId, input) {
    const articles = validateArticles(input);
    const existing = await getArticles(entityType, entityId, database);
    const ownedIds = new Set(existing.map((article) => article.id));
    for (const article of articles) {
        if (!ownedIds.has(article.id)) {
            const conflicts = await all(database, 'SELECT id FROM entity_articles WHERE id = ?', [article.id]);
            if (conflicts.length) throw new Error('Invalid article: ID belongs to another entity');
        }
    }
    for (const [position, article] of articles.entries()) {
        if (ownedIds.has(article.id)) {
            await run(database, `UPDATE entity_articles SET title = ?, body = ?, position = ?
                WHERE id = ? AND entity_type = ? AND entity_id = ?`,
            [article.title, article.body, position, article.id, entityType, entityId]);
        } else {
            await run(database, `INSERT INTO entity_articles (id, entity_type, entity_id, title, body, position)
                VALUES (?, ?, ?, ?, ?, ?)`, [article.id, entityType, entityId, article.title, article.body, position]);
        }
    }
    const retained = new Set(articles.map((article) => article.id));
    for (const article of existing) {
        if (!retained.has(article.id)) {
            await run(database, 'DELETE FROM entity_articles WHERE id = ? AND entity_type = ? AND entity_id = ?',
                [article.id, entityType, entityId]);
        }
    }
}

async function withArticleTransaction(operation) {
    const database = db.filename === ':memory:' ? db : await new Promise((resolve, reject) => {
        const connection = new sqlite3.Database(db.filename, (error) => error ? reject(error) : resolve(connection));
    });
    try {
        await run(database, 'PRAGMA foreign_keys = ON');
        await run(database, 'PRAGMA busy_timeout = 5000');
        await run(database, 'BEGIN IMMEDIATE');
        try {
            const result = await operation(database);
            await run(database, 'COMMIT');
            return result;
        } catch (error) {
            await run(database, 'ROLLBACK');
            throw error;
        }
    } finally {
        if (database !== db) {
            await new Promise((resolve, reject) => database.close((error) => error ? reject(error) : resolve()));
        }
    }
}

module.exports = { getArticles, replaceArticles, withArticleTransaction, run, all };
