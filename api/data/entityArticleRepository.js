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
    const articles = await all(database, `SELECT id, title, body, is_private, last_edited_by, last_edited_at FROM entity_articles
        WHERE entity_type = ? AND entity_id = ? ORDER BY position, id`, [entityType, entityId]);
    return articles.map((article) => ({ ...article, is_private: Boolean(article.is_private) }));
}

async function replaceArticles(database, entityType, entityId, input, actorUsername) {
    if (!actorUsername) throw new Error('Article editor is required');
    const articles = validateArticles(input);
    const existing = await getArticles(entityType, entityId, database);
    const owned = new Map(existing.map((article) => [article.id, article]));
    for (const article of articles) {
        if (!owned.has(article.id)) {
            const conflicts = await all(database, 'SELECT id FROM entity_articles WHERE id = ?', [article.id]);
            if (conflicts.length) throw new Error('Invalid article: ID belongs to another entity');
        }
    }
    const editedAt = new Date().toISOString();
    for (const [position, article] of articles.entries()) {
        const previous = owned.get(article.id);
        if (previous) {
            const changed = previous.title !== article.title || previous.body !== article.body || previous.is_private !== article.is_private;
            await run(database, `UPDATE entity_articles SET title = ?, body = ?, is_private = ?, position = ?, last_edited_by = ?, last_edited_at = ?
                WHERE id = ? AND entity_type = ? AND entity_id = ?`,
            [article.title, article.body, Number(article.is_private), position, changed ? actorUsername : previous.last_edited_by,
                changed ? editedAt : previous.last_edited_at, article.id, entityType, entityId]);
        } else {
            await run(database, `INSERT INTO entity_articles (id, entity_type, entity_id, title, body, position, is_private, last_edited_by, last_edited_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, [article.id, entityType, entityId, article.title, article.body, position, Number(article.is_private), actorUsername, editedAt]);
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
