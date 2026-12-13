const express = require('express');
const request = require('supertest');

jest.mock('../../data/db', () => ({
    db: new (require('sqlite3').Database)(':memory:'),
}));
jest.mock('../../data/authRepository', () => ({
    listAnchoredCharacterIdsByUserId: jest.fn().mockResolvedValue(['hero']),
    findUserById: jest.fn(),
}));

const { db } = require('../../data/db');
const { listAnchoredCharacterIdsByUserId, findUserById } = require('../../data/authRepository');
const { manifestCrudService } = require('../../data/genericCrudService');
const { buildAllCreateTableSql } = require('../../data/schemaBuilder');
const { domainManifest } = require('../../../common/domainManifest');
const { runStatement } = require('../../utils/migrationService');
const proposalMigration = require('../../migrations/002-audit-and-proposals');
const articleMigration = require('../../migrations/012-entity-articles');
const articleAuditMigration = require('../../migrations/013-article-audit');
const articlePrivacyMigration = require('../../migrations/014-private-articles');
const classMigration = require('../../migrations/015-classes');
const domainRouter = require('../domainRouter');

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
    const userId = req.get('x-user') || 'user';
    req.auth = { userId, username: userId, role: req.get('x-role') || 'dm' };
    next();
});
app.use('/api', domainRouter);

beforeAll(async () => {
    for (const sql of buildAllCreateTableSql()) await runStatement(db, sql);
    await runStatement(db, 'CREATE TABLE users (id TEXT PRIMARY KEY)');
    await runStatement(db, "INSERT INTO users (id) VALUES ('user'), ('another-player'), ('dm')");
    await proposalMigration.up(db);
    await articleMigration.up(db);
    await articleAuditMigration.up(db);
    await articlePrivacyMigration.up(db);
    await classMigration.up(db);
});

beforeEach(async () => {
    listAnchoredCharacterIdsByUserId.mockResolvedValue(['hero']);
    findUserById.mockImplementation(async (id) => ({ id, username: id }));
    await runStatement(db, 'DELETE FROM edit_proposals');
    for (const relation of Object.values(domainManifest.relations)) {
        await runStatement(db, `DELETE FROM ${relation.table}`);
    }
    for (const entity of Object.values(domainManifest.entities)) {
        await runStatement(db, `DELETE FROM ${entity.table}`);
    }
    for (const id of ['hero', 'other', 'third']) {
        await manifestCrudService.insert('Character', {
            id, name: id, player_character: true, is_public: false,
            deceased: false, short_description: id, intelligence: 10,
        });
    }
    await manifestCrudService.insert('Place', {
        id: 'village', name: 'Village', type: 'town', is_public: false, short_description: 'A village',
    });
});

afterAll(async () => {
    await new Promise((resolve, reject) => db.close(error => error ? reject(error) : resolve()));
});

test('stores ordered articles under their parent and enforces visibility and ownership', async () => {
    const articles = [
        { id: 'one', title: 'First', body: 'First body' },
        { id: 'two', title: 'Second', body: 'Second body' },
    ];
    const saved = await request(app).patch('/api/characters/hero/articles').send(articles);
    expect(saved.status).toBe(200);
    expect((await request(app).get('/api/characters/hero/full').set('x-role', 'player')).body.entity.articles)
        .toEqual(saved.body);
    expect((await request(app).patch('/api/characters/hero/articles').set('x-role', 'player').send([])).status).toBe(403);
    expect((await request(app).patch('/api/places/village/articles').send([articles[0]])).status).toBe(400);
    expect((await request(app).patch('/api/characters/hero/articles').send([{ ...articles[0], body: ' ' }])).status).toBe(400);
    expect((await request(app).patch('/api/characters/hero/articles').send(articles.slice().reverse())).status).toBe(200);
    expect((await request(app).get('/api/characters/hero/full')).body.entity.articles).toEqual(saved.body.slice().reverse());
    await manifestCrudService.remove('Character', { id: 'hero' });
    const remaining = await new Promise((resolve, reject) =>
        db.get('SELECT COUNT(*) AS count FROM entity_articles', (error, row) => error ? reject(error) : resolve(row)));
    expect(remaining.count).toBe(0);
});

test('hides private articles and preserves them when player proposals are accepted', async () => {
    const articles = [
        { id: 'public', title: 'History', body: 'Known', is_private: false },
        { id: 'secret', title: 'Secret DM Notes', body: 'Hidden', is_private: true },
        { id: 'other', title: 'Other', body: 'Known too', is_private: false },
    ];
    expect((await request(app).patch('/api/characters/hero/articles').send(articles)).status).toBe(200);
    const player = await request(app).get('/api/characters/hero/full').set('x-role', 'player');
    expect(player.body.entity.articles.map((article) => article.id)).toEqual(['public', 'other']);
    const dm = await request(app).get('/api/characters/hero/full');
    expect(dm.body.entity.articles).toEqual(expect.arrayContaining([expect.objectContaining(articles[1])]));
    const proposed = [{ id: 'public', title: 'History', body: 'Changed' }];
    for (const invalid of [
        [{ ...proposed[0], is_private: true }],
        [{ id: 'secret', title: 'Stolen', body: 'Changed' }],
    ]) {
        expect((await request(app).post('/api/characters/hero/propose').set('x-role', 'player')
            .send({ articles: invalid })).status).toBe(400);
    }
    const proposal = await request(app).post('/api/characters/hero/propose').set('x-role', 'player')
        .send({ articles: proposed });
    expect(proposal.status).toBe(201);
    expect(JSON.stringify(proposal.body)).not.toContain('Hidden');
    const pending = await request(app).get('/api/characters/hero/full').set('x-role', 'player');
    expect(JSON.stringify(pending.body)).not.toContain('Hidden');
    expect((await request(app).post(`/api/proposals/${proposal.body.id}/accept`)).status).toBe(200);
    const after = await request(app).get('/api/characters/hero/full');
    expect(after.body.entity.articles).toEqual([
        expect.objectContaining({ ...articles[0], body: 'Changed' }),
        expect.objectContaining(articles[1]),
    ]);
});

test('preserves private articles when accepting a proposal created before privacy migration', async () => {
    const articles = [
        { id: 'public', title: 'History', body: 'Known' },
        { id: 'secret', title: 'Secret DM Notes', body: 'Hidden', is_private: true },
    ];
    await request(app).patch('/api/characters/hero/articles').send(articles);
    const proposal = await request(app).post('/api/characters/hero/propose').set('x-role', 'player')
        .send({ articles: [{ ...articles[0], body: 'Changed' }] });
    expect(proposal.status).toBe(201);
    await runStatement(db, 'UPDATE edit_proposals SET base_snapshot = ?, proposed_changes = ? WHERE id = ?', [
        JSON.stringify({ id: 'hero', secret_dm_notes: 'Old hidden snapshot', articles: [articles[0]] }),
        JSON.stringify({ articles: [{ ...articles[0], body: 'Changed' }] }),
        proposal.body.id,
    ]);
    const player = await request(app).get('/api/characters/hero/full').set('x-role', 'player');
    expect(JSON.stringify(player.body)).not.toContain('Hidden');
    expect(JSON.stringify(player.body)).not.toContain('Old hidden snapshot');
    expect((await request(app).post(`/api/proposals/${proposal.body.id}/accept`)).status).toBe(200);
    const dm = await request(app).get('/api/characters/hero/full');
    expect(dm.body.entity.articles).toEqual([
        expect.objectContaining({ ...articles[0], body: 'Changed', is_private: false }),
        expect.objectContaining(articles[1]),
    ]);
});

test('applies DM privacy changes and rejects invalid privacy values', async () => {
    const article = { id: 'secret', title: 'Secret', body: 'Hidden', is_private: true };
    expect((await request(app).patch('/api/characters/hero/articles').send([article])).status).toBe(200);
    expect((await request(app).get('/api/characters/hero/full').set('x-role', 'player')).body.entity.articles).toEqual([]);
    expect((await request(app).patch('/api/characters/hero/articles').send([{ ...article, is_private: 'false' }])).status).toBe(400);
    expect((await request(app).patch('/api/characters/hero/articles').send([{ ...article, is_private: false }])).status).toBe(200);
    expect((await request(app).get('/api/characters/hero/full').set('x-role', 'player')).body.entity.articles)
        .toEqual([expect.objectContaining({ ...article, is_private: false })]);
});

test('tracks article content edits separately from core edits and reordering', async () => {
    await manifestCrudService.update('Character', { id: 'hero' }, { name: 'Core name' }, { actorUsername: 'core-editor' });
    const coreBefore = (await request(app).get('/api/characters/hero/full')).body.entity;
    const articles = [
        { id: 'one', title: 'First', body: 'One' },
        { id: 'two', title: 'Second', body: 'Two' },
    ];
    const created = await request(app).patch('/api/characters/hero/articles').set('x-user', 'dm').send(articles);
    expect(created.body).toEqual(articles.map((article) => ({
        ...article, is_private: false, last_edited_by: 'dm', last_edited_at: expect.any(String),
    })));
    const changed = await request(app).patch('/api/characters/hero/articles').set('x-user', 'another-player')
        .send([{ ...articles[1], body: 'Changed' }, articles[0]]);
    expect(changed.body[0]).toMatchObject({ body: 'Changed', last_edited_by: 'another-player', last_edited_at: expect.any(String) });
    expect(changed.body[1]).toEqual(created.body[0]);
    const reordered = await request(app).patch('/api/characters/hero/articles').set('x-user', 'user')
        .send([articles[0], { ...articles[1], body: 'Changed' }]);
    expect(reordered.body).toEqual(changed.body.slice().reverse());
    const after = (await request(app).get('/api/characters/hero/full')).body.entity;
    expect(after.last_edited_by).toBe(coreBefore.last_edited_by);
    expect(after.last_edited_at).toBe(coreBefore.last_edited_at);
    expect((await request(app).patch('/api/characters/hero/articles').send(created.body)).status).toBe(400);
});

test('credits article proposals to the proposer without changing the core stamp', async () => {
    const articles = [{ id: 'one', title: 'History', body: 'Original' }, { id: 'two', title: 'Other', body: 'Text' }];
    const created = await request(app).patch('/api/characters/hero/articles').set('x-user', 'dm').send(articles);
    const before = (await request(app).get('/api/characters/hero/full')).body.entity;
    expect((await request(app).post('/api/characters/hero/propose').set('x-role', 'player').send({ articles })).status).toBe(400);
    const proposal = await request(app).post('/api/characters/hero/propose').set('x-role', 'player')
        .set('x-user', 'user').send({ articles: [{ ...articles[0], body: 'Proposed' }, articles[1]] });
    expect(proposal.status).toBe(201);
    expect((await request(app).post(`/api/proposals/${proposal.body.id}/accept`).set('x-user', 'dm')).status).toBe(200);
    const after = (await request(app).get('/api/characters/hero/full')).body.entity;
    expect(after.articles[0]).toMatchObject({ body: 'Proposed', last_edited_by: 'user', last_edited_at: expect.any(String) });
    expect(after.articles[1]).toEqual(created.body[1]);
    expect(after.last_edited_by).toBe(before.last_edited_by);
    expect(after.last_edited_at).toBe(before.last_edited_at);
});

test('accepts article and entity changes together and keeps them hidden until approval', async () => {
    const articles = [{ id: 'history', title: 'History', body: 'A new chapter' }];
    const proposal = await request(app).post('/api/characters/hero/propose').set('x-role', 'player')
        .send({ short_description: 'New summary', articles });
    expect(proposal.status).toBe(201);
    const before = await request(app).get('/api/characters/hero/full');
    expect(before.body.entity.articles).toEqual([]);
    expect(before.body.entity.pendingProposal.proposedChanges.articles).toEqual(articles.map((article) => ({ ...article, is_private: false })));
    expect((await request(app).patch('/api/characters/hero/articles').send([])).status).toBe(409);
    const accepted = await request(app).post(`/api/proposals/${proposal.body.id}/accept`);
    expect({ status: accepted.status, body: accepted.body }).toEqual(expect.objectContaining({ status: 200 }));
    const after = await request(app).get('/api/characters/hero/full');
    expect(after.body.entity.short_description).toBe('New summary');
    expect(after.body.entity.last_edited_by).toBe('user');
    expect(after.body.entity.articles).toEqual([{ ...articles[0], is_private: false, last_edited_by: 'user', last_edited_at: expect.any(String) }]);
});

test('rolls back approval if an article ID belongs to another entity', async () => {
    const article = { id: 'existing', title: 'Town', body: 'Town history' };
    expect((await request(app).patch('/api/places/village/articles').send([article])).status).toBe(200);
    const proposal = await request(app).post('/api/characters/hero/propose').set('x-role', 'player')
        .send({ short_description: 'Changed', articles: [article] });
    expect(proposal.status).toBe(201);
    expect((await request(app).post(`/api/proposals/${proposal.body.id}/accept`)).status).toBe(400);
    const character = await request(app).get('/api/characters/hero/full');
    expect(character.body.entity.short_description).toBe('hero');
    expect(character.body.entity.articles).toEqual([]);
    expect(character.body.entity.pendingProposal.id).toBe(proposal.body.id);
    expect((await request(app).get('/api/places/village/full')).body.entity.articles).toEqual([expect.objectContaining(article)]);
});

test('rolls back article writes if the proposed entity update fails', async () => {
    await runStatement(db, `CREATE TRIGGER reject_test_summary BEFORE UPDATE OF short_description ON characters
        WHEN NEW.short_description = 'Rejected' BEGIN SELECT RAISE(ABORT, 'Rejected summary'); END`);
    try {
        const proposal = await request(app).post('/api/characters/hero/propose').set('x-role', 'player')
            .send({ short_description: 'Rejected', articles: [{ id: 'new', title: 'History', body: 'Text' }] });
        expect(proposal.status).toBe(201);
        expect((await request(app).post(`/api/proposals/${proposal.body.id}/accept`)).status).not.toBe(200);
        const detail = await request(app).get('/api/characters/hero/full');
        expect(detail.body.entity.short_description).toBe('hero');
        expect(detail.body.entity.articles).toEqual([]);
        expect(detail.body.entity.pendingProposal.id).toBe(proposal.body.id);
    } finally {
        await runStatement(db, 'DROP TRIGGER reject_test_summary');
    }
});

test('requires a summary and spell details on create, update and proposal', async () => {
    expect((await request(app).post('/api/spells').send({
        id: 'spark', name: 'Spark', is_public: true, details: 'Rules',
    })).status).toBe(400);
    expect((await request(app).post('/api/spells').send({
        id: 'spark', name: 'Spark', is_public: true, short_description: 'A spark', details: 'Rules',
    })).status).toBe(201);
    expect((await request(app).patch('/api/spells/spark').send({ details: ' ' })).status).toBe(400);
    expect((await request(app).post('/api/spells/spark/propose').set('x-role', 'player')
        .send({ short_description: '' })).status).toBe(400);
});

test('requires a nonblank summary when creating every subject, but not an alias', async () => {
    const subjects = {
        characters: { player_character: false, deceased: false },
        classes: {},
        deities: {},
        events: {},
        items: {},
        organizations: { type: 'guild' },
        places: { type: 'town' },
        spells: { details: 'Rules' },
        spheres: {},
    };
    expect(Object.keys(subjects).sort()).toEqual(
        Object.entries(domainManifest.entities).filter(([name]) => name !== 'Alias').map(([, def]) => def.route).sort()
    );
    for (const [route, extra] of Object.entries(subjects)) {
        const payload = { id: 'new-subject', name: 'New subject', is_public: true, ...extra };
        for (const summary of [undefined, null, '', '  ']) {
            const response = await request(app).post(`/api/${route}`).send({ ...payload, short_description: summary });
            expect(response.status).toBe(400);
        }
        const response = await request(app).post(`/api/${route}`).send({ ...payload, short_description: 'A summary' });
        expect(response.status).toBe(201);
        expect(response.body.short_description).toBe('A summary');
    }

    expect((await request(app).post('/api/aliases').send({
        is_public: true, entity_type: 'character', entity_id: 'hero', alias: 'A name',
    })).status).toBe(201);
    expect((await request(app).patch('/api/characters/hero').send({ short_description: ' ' })).status).toBe(400);
    expect((await request(app).post('/api/characters/hero/propose').set('x-role', 'player')
        .send({ short_description: ' ' })).status).toBe(400);
});

test('stores class information in articles and keeps class relationships DM-managed', async () => {
    expect((await request(app).post('/api/classes').send({
        id: 'mage', name: 'Mage', is_public: true, short_description: 'A mage',
    })).status).toBe(201);
    expect((await request(app).patch('/api/classes/mage/articles').send([
        { id: 'ability', title: 'Spellcasting', body: 'Class abilities' },
    ])).status).toBe(200);
    expect((await request(app).post('/api/classes/mage/propose').set('x-role', 'player')
        .send({ name: 'Other' })).status).toBe(403);
    for (const level of [0, -1, 1.5, null]) {
        expect((await request(app).post('/api/characters/hero/classes')
            .send({ id: 'mage', level })).status).toBe(400);
    }
    expect((await request(app).post('/api/characters/hero/classes')
        .send({ id: 'mage', level: 2, visibility_direction: 'both' })).status).toBe(201);
    const player = await request(app).get('/api/characters/hero/full').set('x-role', 'player');
    expect(player.status).toBe(200);
    const relation = player.body.related.classes[0];
    expect(relation.relationship.level).toBe(2);
    expect(relation.classBenefits).toBeUndefined();
    expect(JSON.stringify(player.body)).not.toContain('Class abilities');
    const classPage = await request(app).get('/api/classes/mage/full').set('x-role', 'player');
    expect(classPage.body.entity.articles[0].body).toBe('Class abilities');
    expect(classPage.body.entity.classContent).toBeUndefined();
    expect((await request(app).post('/api/characters/hero/classes/mage/propose').set('x-role', 'player')
        .send({ level: 3 })).status).toBe(403);
    expect((await request(app).patch('/api/characters/hero/classes/mage').send({ visibility_direction: 'second_to_first' })).status).toBe(200);
    const hidden = await request(app).get('/api/characters/hero/full').set('x-role', 'player');
    expect(hidden.body.related.classes).toEqual([]);
});

test('creates from both sides and filters relations by their own direction', async () => {
    const first = await request(app).post('/api/characters/hero/places').send({
        id: 'village', short_description: 'Hero visited',
        timeline: [{ id: 'private', description: 'Private timeline detail', date: null }],
    });
    expect({ status: first.status, body: first.body }).toEqual(expect.objectContaining({ status: 201 }));
    expect(first.body.visibility_direction).toBe('first_to_second');

    const second = await request(app).post('/api/places/village/characters').send({
        id: 'other', short_description: 'Other visited',
    });
    expect(second.status).toBe(201);
    expect(second.body.visibility_direction).toBe('second_to_first');

    const place = await request(app).get('/api/places/village/full').set('x-role', 'player');
    expect(place.status).toBe(200);
    expect(place.body.related.characters.map(record => record.id)).toEqual(['other']);
    expect(JSON.stringify(place.body)).not.toContain('Private timeline detail');
    expect((await request(app).get('/api/characters/other').set('x-role', 'player')).status).toBe(200);
    expect((await request(app).get('/api/places/village/characters/hero').set('x-role', 'player')).status).toBe(404);
    const preview = await request(app).get('/api/places/village/full').set('x-viewing-character', 'hero');
    expect(preview.body.related.characters.map(record => record.id)).toEqual(['other']);

    await manifestCrudService.update('Character', { id: 'hero' }, { intelligence: 3 });
    const limited = await request(app).get('/api/places/village/full').set('x-role', 'player');
    expect(limited.body.related.characters).toEqual([{ id: 'other', name: 'other', locked: true }]);
    await manifestCrudService.update('Character', { id: 'hero' }, { intelligence: 10 });

    const dmPlace = await request(app).get('/api/places/village/full');
    expect(dmPlace.body.related.characters.map(record => record.id).sort()).toEqual(['hero', 'other']);
    const change = await request(app).patch('/api/places/village/characters/hero')
        .send({ visibility_direction: 'both' });
    expect(change.status).toBe(200);
    const updated = await request(app).get('/api/places/village/full').set('x-role', 'player');
    expect(updated.body.related.characters.map(record => record.id).sort()).toEqual(['hero', 'other']);

    const invalid = await request(app).patch('/api/places/village/characters/hero')
        .send({ visibility_direction: 'sideways' });
    expect(invalid.status).toBe(400);
});

test('keeps opposite self-relation rows independently editable', async () => {
    for (const [source, target] of [['hero', 'third'], ['third', 'hero']]) {
        const response = await request(app).post(`/api/characters/${source}/characters`).send({
            id: target, relationship_type: source === 'hero' ? 'friend' : 'rival', short_description: source,
        });
        expect({ status: response.status, body: response.body }).toEqual(expect.objectContaining({ status: 201 }));
    }
    const detail = await request(app).get('/api/characters/hero/full');
    const third = detail.body.related.characters.filter(record => record.id === 'third');
    expect(third.map(record => record.relationship.relationAnchorIndex).sort()).toEqual([0, 1]);
    expect(third.map(record => record.relationship.relationship_type).sort()).toEqual(['friend', 'rival']);
    const response = await request(app)
        .patch('/api/characters/hero/characters/third?anchorMemberIndex=1')
        .send({ visibility_direction: 'both' });
    expect(response.status).toBe(400);
    const first = await manifestCrudService.getOne('CharacterRelationship', {
        character_id: 'hero', related_id: 'third',
    });
    const second = await manifestCrudService.getOne('CharacterRelationship', {
        character_id: 'third', related_id: 'hero',
    });
    expect(first.visibility_direction).toBe('first_to_second');
    expect(second.visibility_direction).toBe('first_to_second');

    const playerDetail = await request(app).get('/api/characters/hero/full').set('x-role', 'player');
    const visible = playerDetail.body.related.characters.filter(record => record.id === 'third');
    expect(visible).toHaveLength(1);
    expect(visible[0].relationship.relationship_type).toBe('friend');
    expect(visible[0].relationship.relationAnchorIndex).toBe(0);
});

test('enforces origin-to-target visibility for character relationships', async () => {
    const invalid = await request(app).post('/api/characters/hero/characters').send({
        id: 'third', relationship_type: 'friend', short_description: 'Friends', visibility_direction: 'both',
    });
    expect(invalid.status).toBe(400);
    const reverse = await request(app).post('/api/characters/hero/characters?anchorMemberIndex=1').send({
        id: 'third', relationship_type: 'rival', short_description: 'A rival',
    });
    expect(reverse.status).toBe(201);
    expect(reverse.body.character_id).toBe('third');
    expect(reverse.body.related_id).toBe('hero');
    expect(reverse.body.visibility_direction).toBe('first_to_second');
    const otherDirection = await request(app)
        .patch('/api/characters/hero/characters/third?anchorMemberIndex=1')
        .send({ visibility_direction: 'second_to_first' });
    expect(otherDirection.status).toBe(400);
});

test('creates an undated connection and edits, reorders and clears its timeline', async () => {
    const created = await request(app).post('/api/characters/hero/places').send({
        id: 'village', short_description: 'Visits the village',
    });
    expect(created.status).toBe(201);
    expect(created.body.timeline).toEqual([]);
    const entries = [
        { id: 'first', description: 'Arrived', date: null },
        { id: 'second', description: 'Returned', date: '0200200001_age-of-descent-default' },
    ];
    const url = '/api/characters/hero/places/village';
    const saved = await request(app).patch(url).send({ timeline: entries });
    expect(saved.status).toBe(200);
    expect(saved.body.record.timeline).toEqual(entries);
    const reordered = await request(app).patch(url).send({ timeline: entries.slice().reverse() });
    expect(reordered.body.record.timeline.map(entry => entry.id)).toEqual(['second', 'first']);
    const full = await request(app).get('/api/characters/hero/full').set('x-role', 'player');
    expect(full.body.related.places[0].relationship.timeline).toEqual(entries.slice().reverse());
    expect((await request(app).patch(url).send({ timeline: [
        { id: 'first', description: 'Invalid', date: 'not-a-date' },
    ] })).status).toBe(400);
    expect((await request(app).patch(url).send({ timeline: [entries[0], entries[0]] })).status).toBe(400);
    const cleared = await request(app).patch(url).send({ timeline: [] });
    expect(cleared.body.record.timeline).toEqual([]);
});

test('players propose timeline replacements for review without changing the accepted timeline', async () => {
    const url = '/api/characters/hero/places/village';
    const original = [
        { id: 'first', description: 'Arrived', date: null },
        { id: 'second', description: 'Returned', date: null },
    ];
    await request(app).post('/api/characters/hero/places').send({
        id: 'village', short_description: 'Visits the village', timeline: original,
    });

    const unchanged = await request(app).post(`${url}/propose`).set('x-role', 'player')
        .send({ timeline: original.map(({ id, description, date }) => ({ date, description, id })) });
    expect(unchanged.status).toBe(400);
    expect(unchanged.body.error).toMatch(/No proposed changes/);
    expect((await request(app).post(`${url}/propose`).set('x-role', 'player')
        .send({ timeline: [original[0], original[0]] })).status).toBe(400);

    const proposed = [original[1], { id: 'third', description: 'Left', date: null }];
    const response = await request(app).post(`${url}/propose`).set('x-role', 'player')
        .send({ timeline: proposed });
    expect(response.status).toBe(201);
    expect(response.body.proposedChanges).toEqual({ timeline: proposed });
    const detail = await request(app).get('/api/characters/hero/full').set('x-role', 'player');
    expect(detail.body.related.places[0].relationship).toMatchObject({
        timeline: original, pendingProposal: { proposedChanges: { timeline: proposed } },
    });
    expect((await request(app).patch(url).send({ timeline: [] })).status).toBe(409);
    expect((await request(app).post(`/api/proposals/${response.body.id}/accept`)).status).toBe(200);
    expect((await request(app).get('/api/characters/hero/full')).body.related.places[0].relationship.timeline)
        .toEqual(proposed);

    const clear = await request(app).post(`${url}/propose`).set('x-role', 'player').send({ timeline: [] });
    expect(clear.status).toBe(201);
    expect((await request(app).post(`/api/proposals/${clear.body.id}/reject`)).status).toBe(200);
    expect((await request(app).get('/api/characters/hero/full')).body.related.places[0].relationship.timeline)
        .toEqual(proposed);
    const clearAgain = await request(app).post(`${url}/propose`).set('x-role', 'player').send({ timeline: [] });
    expect(clearAgain.status).toBe(201);
    expect((await request(app).post(`/api/proposals/${clearAgain.body.id}/accept`)).status).toBe(200);
    expect((await request(app).get('/api/characters/hero/full')).body.related.places[0].relationship.timeline)
        .toEqual([]);
});

test('timeline proposals respect character perspective and player access', async () => {
    await manifestCrudService.update('Character', { id: 'third' }, { player_character: false });
    await request(app).post('/api/characters/hero/characters').send({
        id: 'third', relationship_type: 'friend', short_description: 'Friends',
    });
    await request(app).post('/api/characters/third/characters').send({
        id: 'hero', relationship_type: 'rival', short_description: 'Rivals',
    });
    const entries = [{ id: 'meeting', description: 'Met', date: null }];
    const response = await request(app)
        .post('/api/characters/hero/characters/third/propose?anchorMemberIndex=0')
        .set('x-role', 'player').send({ timeline: entries });
    expect(response.status).toBe(201);
    expect((await request(app).post(`/api/proposals/${response.body.id}/accept`)).status).toBe(200);
    expect((await manifestCrudService.getOne('CharacterRelationship', {
        character_id: 'hero', related_id: 'third',
    })).timeline).toEqual(entries);
    expect((await manifestCrudService.getOne('CharacterRelationship', {
        character_id: 'third', related_id: 'hero',
    })).timeline).toEqual([]);
    expect((await request(app).post('/api/characters/hero/characters/third/propose?anchorMemberIndex=1')
        .set('x-role', 'player').send({ timeline: entries })).status).toBe(404);
    await manifestCrudService.update('Character', { id: 'third' }, { player_character: true });
    const clear = await request(app).post('/api/characters/hero/characters/third/propose?anchorMemberIndex=0')
        .set('x-role', 'player').send({ timeline: [] });
    expect(clear.status).toBe(201);
    expect((await request(app).post(`/api/proposals/${clear.body.id}/accept`)).status).toBe(200);
});

test('players can propose article and timeline edits to their outgoing relationship with another player', async () => {
    for (const [source, target] of [['hero', 'third'], ['third', 'hero'], ['third', 'other']]) {
        expect((await request(app).post(`/api/characters/${source}/characters`).send({
            id: target, relationship_type: 'friend', short_description: source,
        })).status).toBe(201);
    }

    const url = '/api/characters/hero/characters/third/propose?anchorMemberIndex=0';
    const article = await request(app).post(url).set('x-role', 'player')
        .send({ short_description: 'Close friends', long_explanation: 'Their story' });
    expect(article.status).toBe(201);
    expect((await request(app).post(`/api/proposals/${article.body.id}/accept`)).status).toBe(200);

    const timeline = [{ id: 'meeting', description: 'Met', date: null }];
    const proposal = await request(app).post(url).set('x-role', 'player').send({ timeline });
    expect(proposal.status).toBe(201);
    expect((await request(app).post(`/api/proposals/${proposal.body.id}/accept`)).status).toBe(200);
    expect(await manifestCrudService.getOne('CharacterRelationship', {
        character_id: 'hero', related_id: 'third',
    })).toMatchObject({ short_description: 'Close friends', long_explanation: 'Their story', timeline });
    expect(await manifestCrudService.getOne('CharacterRelationship', {
        character_id: 'third', related_id: 'hero',
    })).toMatchObject({ short_description: 'third', timeline: [] });

    expect((await request(app).post('/api/characters/hero/characters/third/propose?anchorMemberIndex=1')
        .set('x-role', 'player').send({ long_explanation: 'Not mine' })).status).toBe(404);
    expect((await request(app).post('/api/characters/third/characters/hero/propose')
        .set('x-role', 'player').send({ long_explanation: 'Not mine' })).status).toBe(403);
    expect((await request(app).post('/api/characters/third/characters/other/propose')
        .set('x-role', 'player').send({ long_explanation: 'Not mine' })).status).toBe(403);
    expect((await request(app).post('/api/characters/third/propose')
        .set('x-role', 'player').send({ long_explanation: 'Not mine' })).status).toBe(403);
    await request(app).post('/api/characters/third/places').send({
        id: 'village', short_description: 'Visited',
    });
    expect((await request(app).post('/api/characters/third/places/village/propose')
        .set('x-role', 'player').send({ long_explanation: 'Not mine' })).status).toBe(403);
});

test('owned outgoing relationships still require a fully visible target', async () => {
    await request(app).post('/api/characters/hero/characters').send({
        id: 'third', relationship_type: 'friend', short_description: 'Friends',
    });
    await manifestCrudService.update('Character', { id: 'hero' }, { intelligence: 1 });
    const response = await request(app).post('/api/characters/hero/characters/third/propose')
        .set('x-role', 'player').send({ timeline: [{ id: 'meeting', description: 'Met', date: null }] });
    expect(response.status).toBe(404);
});

test('relationship ownership is independent of the selected viewing character', async () => {
    listAnchoredCharacterIdsByUserId.mockResolvedValue(['hero', 'other']);
    for (const [source, target] of [['hero', 'other'], ['other', 'third']]) {
        expect((await request(app).post(`/api/characters/${source}/characters`).send({
            id: target, relationship_type: 'friend', short_description: source,
        })).status).toBe(201);
    }
    const proposal = await request(app).post('/api/characters/other/characters/third/propose')
        .set('x-role', 'player').set('x-viewing-character', 'hero')
        .send({ long_explanation: 'Other character perspective' });
    expect(proposal.status).toBe(201);
});

test('keeps timelines separate between character perspectives', async () => {
    for (const [source, target] of [['hero', 'third'], ['third', 'hero']]) {
        await request(app).post(`/api/characters/${source}/characters`).send({
            id: target, relationship_type: 'friend', short_description: source,
        });
    }
    await request(app).patch('/api/characters/hero/characters/third?anchorMemberIndex=0').send({
        timeline: [{ id: 'meeting', description: 'A friendly meeting', date: null }],
    });
    const detail = await request(app).get('/api/characters/hero/full');
    const rows = detail.body.related.characters.filter(record => record.id === 'third');
    expect(rows.find(record => record.relationship.relationAnchorIndex === 0).relationship.timeline).toHaveLength(1);
    expect(rows.find(record => record.relationship.relationAnchorIndex === 1).relationship.timeline).toEqual([]);
});

test('does not expose relation details from a locked source or target', async () => {
    await request(app).patch('/api/places/village/articles')
        .send([{ id: 'hidden-article', title: 'Private history', body: 'Hidden article content' }]);
    await manifestCrudService.insert('CharacterPlace', {
        character_id: 'hero', place_id: 'village',
        short_description: 'Hero visited', visibility_direction: 'first_to_second',
        timeline: [{ id: 'hidden', description: 'Hidden timeline detail', date: null }],
    });
    await manifestCrudService.update('Character', { id: 'hero' }, { intelligence: 1 });
    const list = await request(app).get('/api/places/village/characters').set('x-role', 'player');
    expect(list.status).toBe(404);
    const specific = await request(app)
        .get('/api/characters/hero/places/village').set('x-role', 'player');
    expect(specific.status).toBe(404);
    const detail = await request(app).get('/api/characters/hero/full').set('x-role', 'player');
    expect(detail.body.related.places).toEqual([{ id: 'village', name: 'Village', locked: true }]);
    expect(JSON.stringify(detail.body)).not.toContain('Hidden timeline detail');
    const lockedPlace = await request(app).get('/api/places/village/full').set('x-role', 'player');
    expect(lockedPlace.body.entity.locked).toBe(true);
    expect(JSON.stringify(lockedPlace.body)).not.toContain('Hidden article content');
    expect((await request(app).post('/api/characters/hero/places/village/propose').set('x-role', 'player')
        .send({ timeline: [] })).status).toBe(404);
});

test('creates and edits a simple relation from its second member', async () => {
    await manifestCrudService.insert('Event', {
        id: 'festival', name: 'Festival', is_public: false, short_description: 'A festival',
    });
    const created = await request(app).post('/api/places/village/events').send({ id: 'festival' });
    expect(created.status).toBe(201);
    expect(created.body.visibility_direction).toBe('second_to_first');
    const place = await request(app).get('/api/places/village/full');
    expect(place.body.related.events[0].relationship.visibility_direction).toBe('second_to_first');
    const updated = await request(app).patch('/api/places/village/events/festival')
        .send({ visibility_direction: 'both' });
    expect(updated.status).toBe(200);
    expect(updated.body.record.visibility_direction).toBe('both');
});

test('players cannot propose a direction change', async () => {
    await manifestCrudService.insert('CharacterPlace', {
        character_id: 'hero', place_id: 'village',
        short_description: 'Hero visited', visibility_direction: 'first_to_second',
    });
    const response = await request(app)
        .post('/api/characters/hero/places/village/propose')
        .set('x-role', 'player')
        .send({ visibility_direction: 'both' });
    expect(response.status).toBe(400);
    expect(response.body.error).toMatch(/not player-proposable/);
});

test('authors amend one entity proposal across sections and can revert individual changes', async () => {
    const create = await request(app).post('/api/characters/hero/propose')
        .set('x-role', 'player').send({ short_description: 'New description' });
    expect({ status: create.status, body: create.body }).toEqual(expect.objectContaining({ status: 201 }));
    const proposalId = create.body.id;

    const amend = await request(app).patch('/api/characters/hero/propose')
        .set('x-role', 'player').send({ proposalId, changes: { articles: [{ id: 'history', title: 'History', body: 'New history' }] } });
    expect(amend.status).toBe(200);
    expect(amend.body.proposedChanges).toEqual({
        short_description: 'New description', articles: [{ id: 'history', title: 'History', body: 'New history', is_private: false }],
    });
    expect((await manifestCrudService.getOne('Character', { id: 'hero' })).short_description).toBe('hero');
    expect((await request(app).patch('/api/characters/hero').send({ name: 'Blocked' })).status).toBe(409);

    const clear = await request(app).patch('/api/characters/hero/propose')
        .set('x-role', 'player').send({ proposalId, changes: { articles: [] } });
    expect(clear.body.proposedChanges).toEqual({ short_description: 'New description' });
    await request(app).patch('/api/characters/hero/propose')
        .set('x-role', 'player').send({ proposalId, changes: { articles: [{ id: 'history', title: 'History', body: 'New history' }] } });

    const revert = await request(app).patch('/api/characters/hero/propose')
        .set('x-role', 'player').send({ proposalId, changes: { short_description: 'hero' } });
    expect(revert.body.proposedChanges).toEqual({ articles: [{ id: 'history', title: 'History', body: 'New history', is_private: false }] });

    const accept = await request(app).post(`/api/proposals/${proposalId}/accept`);
    expect(accept.status).toBe(200);
    const record = await manifestCrudService.getOne('Character', { id: 'hero' });
    expect(record.short_description).toBe('hero');
    expect((await request(app).get('/api/characters/hero/full')).body.entity.articles)
        .toEqual([{ id: 'history', title: 'History', body: 'New history', is_private: false, last_edited_by: 'user', last_edited_at: expect.any(String) }]);
    const stale = await request(app).patch('/api/characters/hero/propose')
        .set('x-role', 'player').send({ proposalId, changes: { name: 'Too late' } });
    expect(stale.status).toBe(409);
});

test('only the author can amend, and reverting the last change withdraws the proposal', async () => {
    const create = await request(app).post('/api/characters/hero/propose')
        .set('x-role', 'player').send({ short_description: 'Proposed' });
    const proposalId = create.body.id;
    const other = await request(app).patch('/api/characters/hero/propose')
        .set('x-role', 'player').set('x-user', 'another-player')
        .send({ proposalId, changes: { short_description: 'Other' } });
    expect(other.status).toBe(403);
    const forbiddenField = await request(app).patch('/api/characters/hero/propose')
        .set('x-role', 'player').send({ proposalId, changes: { is_public: true } });
    expect(forbiddenField.status).toBe(400);

    const revert = await request(app).patch('/api/characters/hero/propose')
        .set('x-role', 'player').send({ proposalId, changes: { short_description: 'hero' } });
    expect(revert.status).toBe(200);
    expect(revert.body).toBeNull();
    expect((await request(app).patch('/api/characters/hero').send({ name: 'Unlocked' })).status).toBe(200);
    expect((await request(app).patch('/api/characters/hero/propose')
        .set('x-role', 'player').send({ proposalId, changes: { name: 'Stale' } })).status).toBe(409);
});

test('conditional amendments reject proposals changed or resolved since they were read', async () => {
    const { getPendingProposalForTarget, amendPendingProposal, markRejected } = require('../../data/editProposalRepository');
    await request(app).post('/api/characters/hero/propose')
        .set('x-role', 'player').send({ short_description: 'Proposed' });
    const original = await getPendingProposalForTarget('Character', { id: 'hero' });
    const first = await amendPendingProposal(original, { short_description: 'Amended' });
    expect(first.proposed_changes).toEqual({ short_description: 'Amended' });
    expect(await amendPendingProposal(original, { short_description: 'Outdated' })).toBeNull();
    await markRejected(first.id, { reviewedBy: 'dm', reviewedAt: new Date().toISOString() });
    expect(await amendPendingProposal(first, { short_description: 'Too late' })).toBeNull();
});

test('acceptance and amendments serialize so acceptance applies the latest proposal', async () => {
    const { getPendingProposalForTarget, amendPendingProposal, acceptPendingProposal } = require('../../data/editProposalRepository');
    const create = await request(app).post('/api/characters/hero/propose')
        .set('x-role', 'player').send({ short_description: 'Original proposal' });
    const original = await getPendingProposalForTarget('Character', { id: 'hero' });

    let startApplying;
    const applying = new Promise(resolve => { startApplying = resolve; });
    let releaseApply;
    const applyGate = new Promise(resolve => { releaseApply = resolve; });
    const acceptance = acceptPendingProposal(create.body.id, {
        reviewedBy: 'dm',
        reviewedAt: new Date().toISOString(),
    }, async proposal => {
        startApplying();
        await applyGate;
        await manifestCrudService.update('Character', { id: 'hero' }, proposal.proposed_changes);
    });

    await applying;
    let amendmentFinished = false;
    const amendment = amendPendingProposal(original, { short_description: 'Amended proposal' })
        .then(result => {
            amendmentFinished = true;
            return result;
        });
    await Promise.resolve();
    expect(amendmentFinished).toBe(false);

    releaseApply();
    const [accepted, amended] = await Promise.all([acceptance, amendment]);
    expect(accepted.kind).toBe('accepted');
    expect(accepted.proposal.proposed_changes).toEqual({ short_description: 'Original proposal' });
    expect(amended).toBeNull();
    expect((await manifestCrudService.getOne('Character', { id: 'hero' })).short_description)
        .toBe('Original proposal');
});
