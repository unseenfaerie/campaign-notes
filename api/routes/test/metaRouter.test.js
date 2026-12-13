const request = require('supertest');
const express = require('express');
const jwt = require('jsonwebtoken');

const { requireAuth } = require('../../middleware/authMiddleware');
const router = require('../metaRouter');
const { domainManifest } = require('../../../common/domainManifest');
const { getEnumValues } = require('../../../common/enums');

const ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || 'dev-access-secret-change-me';

function createTestApp() {
    const app = express();
    app.use(express.json());
    app.use('/api/meta', requireAuth, router);
    return app;
}

const app = createTestApp();

function bearerToken(role = 'dm') {
    const token = jwt.sign({ role, username: 'tester' }, ACCESS_SECRET, {
        subject: 'test-user',
        expiresIn: '5m',
    });
    return `Bearer ${token}`;
}

describe('metaRouter', () => {
    it('returns 401 without a bearer token', async () => {
        const res = await request(app).get('/api/meta');
        expect(res.status).toBe(401);
    });

    it('returns entity form schemas for any authenticated role', async () => {
        const res = await request(app)
            .get('/api/meta')
            .set('Authorization', bearerToken('player'));

        expect(res.status).toBe(200);
        expect(Array.isArray(res.body.entities)).toBe(true);
        expect(res.body.entities.length).toBeGreaterThan(0);
    });

    it('exposes manifest-defined entity catalog metadata', async () => {
        const res = await request(app)
            .get('/api/meta')
            .set('Authorization', bearerToken());

        expect(res.status).toBe(200);

        const character = res.body.entities.find((entity) => entity.route === 'characters');
        expect(character).toMatchObject({
            label: 'Characters',
            singularLabel: 'Character',
            navigation: true,
            default: true,
        });

        const alias = res.body.entities.find((entity) => entity.route === 'aliases');
        expect(alias).toMatchObject({
            label: 'Aliases',
            singularLabel: 'Alias',
            navigation: false,
            default: false,
        });
    });

    it('projects entity identity fields first', async () => {
        const res = await request(app)
            .get('/api/meta')
            .set('Authorization', bearerToken());

        expect(res.status).toBe(200);

        const character = res.body.entities.find((entity) => entity.route === 'characters');
        expect(character).toBeDefined();
        expect(character.name).toBe('Character');
        expect(character.idField).toBe('id');

        const fieldNames = character.fields.map((field) => field.name);
        expect(fieldNames.slice(0, 3)).toEqual(['name', 'id', 'player_character']);

        const idField = character.fields.find((field) => field.name === 'id');
        expect(idField).toMatchObject({
            type: 'string',
            required: true,
            primary: true,
            format: 'slug',
        });

        const birthdateField = character.fields.find((field) => field.name === 'birthdate');
        expect(birthdateField).toMatchObject({
            type: 'loreDate',
            required: false,
            primary: false,
        });
    });

    it('exposes place and event ordering as relations rather than fields', async () => {
        const res = await request(app)
            .get('/api/meta')
            .set('Authorization', bearerToken());

        expect(res.status).toBe(200);

        const event = res.body.entities.find((entity) => entity.route === 'events');
        expect(event.fields.find((field) => field.name === 'previous_event_id')).toBeUndefined();
        expect(event.fields.find((field) => field.name === 'next_event_id')).toBeUndefined();
        expect(res.body.relationsByEntityRoute.events).toContainEqual(expect.objectContaining({
            relationName: 'EventSequence', relatedRoute: 'events', kind: 'simple',
        }));

        const place = res.body.entities.find((entity) => entity.route === 'places');
        const parentField = place.fields.find((field) => field.name === 'parent_id');
        expect(parentField).toBeUndefined();
    });

    it('exposes manifest-defined relationship heading metadata from both perspectives', async () => {
        const res = await request(app)
            .get('/api/meta')
            .set('Authorization', bearerToken('player'));

        expect(res.status).toBe(200);
        for (const [route, name, heading] of [
            ['events', 'EventSequence', { labels: ['Next', 'Previous'] }],
            ['places', 'PlaceContainment', { labels: ['Parent', 'Child'] }],
            ['characters', 'CharacterRelationship', { field: 'relationship_type' }],
            ['characters', 'CharacterDeity', { field: 'relationship_type' }],
            ['deities', 'CharacterDeity', { field: 'relationship_type' }],
            ['characters', 'CharacterOrganization', { field: 'role' }],
            ['organizations', 'CharacterOrganization', { field: 'role' }],
            ['characters', 'CharacterClass', { field: 'level' }],
            ['classes', 'CharacterClass', { field: 'level' }],
        ]) {
            const relation = res.body.relationsByEntityRoute[route].find((item) => item.relationName === name);
            expect(relation.heading).toEqual(heading);
        }
    });

    it('does not expose heading metadata for a DM-only relation field to players', async () => {
        const field = domainManifest.relations.CharacterDeity.payload.relationship_type;
        const previousAccess = field.access;
        field.access = { dmOnly: true };
        try {
            const player = await request(app).get('/api/meta').set('Authorization', bearerToken('player'));
            const dm = await request(app).get('/api/meta').set('Authorization', bearerToken('dm'));
            const relation = (res) => res.body.relationsByEntityRoute.characters.find((item) => item.relationName === 'CharacterDeity');
            expect(relation(player).heading).toBeUndefined();
            expect(relation(player).fields.find((item) => item.name === 'relationship_type')).toBeUndefined();
            expect(relation(dm).heading.field).toBe('relationship_type');
        } finally {
            if (previousAccess) field.access = previousAccess;
            else delete field.access;
        }
    });

    it('exposes all place type enum values', async () => {
        const res = await request(app)
            .get('/api/meta')
            .set('Authorization', bearerToken());

        expect(res.status).toBe(200);

        const place = res.body.entities.find((entity) => entity.route === 'places');
        const typeField = place.fields.find((field) => field.name === 'type');
        expect(typeField.enum).toEqual(getEnumValues(domainManifest.entities.Place.fields.type.enum));
    });

    it('marks autoIncrement primary keys so forms can skip them', async () => {
        const res = await request(app)
            .get('/api/meta')
            .set('Authorization', bearerToken());

        expect(res.status).toBe(200);

        const alias = res.body.entities.find((entity) => entity.route === 'aliases');
        expect(alias).toBeDefined();

        const idField = alias.fields.find((field) => field.name === 'id');
        expect(idField).toMatchObject({
            type: 'number',
            required: true,
            primary: true,
            autoIncrement: true,
        });
    });

    it('exposes boolean fields so forms can render a checkbox control', async () => {
        const res = await request(app)
            .get('/api/meta')
            .set('Authorization', bearerToken());

        expect(res.status).toBe(200);

        const character = res.body.entities.find((entity) => entity.route === 'characters');
        const deceasedField = character.fields.find((field) => field.name === 'deceased');
        expect(deceasedField).toMatchObject({
            type: 'boolean',
            required: true,
            primary: false,
        });

        const birthdateField = character.fields.find((field) => field.name === 'birthdate');
        expect(birthdateField.type).toBe('loreDate');
    });

    it('exposes a required summary for every entity except aliases', async () => {
        const res = await request(app)
            .get('/api/meta')
            .set('Authorization', bearerToken());

        expect(res.status).toBe(200);

        for (const entity of res.body.entities) {
            const shortDescription = entity.fields.find((field) => field.name === 'short_description');
            if (entity.name === 'Alias') {
                expect(shortDescription).toBeUndefined();
            } else {
                expect(shortDescription).toMatchObject({ type: 'string', required: true });
                expect(shortDescription.expository).toBeUndefined();
            }
        }
    });

    it('does not expose the retired secret notes field in entity schemas', async () => {
        const dmResponse = await request(app)
            .get('/api/meta')
            .set('Authorization', bearerToken('dm'));
        const playerResponse = await request(app)
            .get('/api/meta')
            .set('Authorization', bearerToken('player'));

        for (const route of ['characters', 'deities', 'events', 'items', 'organizations', 'places', 'spells']) {
            const dmFields = dmResponse.body.entities.find((entity) => entity.route === route).fields;
            expect(dmFields.some((field) => field.name === 'secret_dm_notes')).toBe(false);
            const playerFields = playerResponse.body.entities.find((entity) => entity.route === route).fields;
            expect(playerFields.some((field) => field.name === 'secret_dm_notes')).toBe(false);
        }
    });

    it('exposes alignment enum values for character and deity forms', async () => {
        const res = await request(app)
            .get('/api/meta')
            .set('Authorization', bearerToken());

        expect(res.status).toBe(200);

        for (const route of ['characters', 'deities']) {
            const entity = res.body.entities.find((item) => item.route === route);
            const alignmentField = entity.fields.find((field) => field.name === 'alignment');
            const entityDef = Object.values(domainManifest.entities).find((item) => item.route === route);
            expect(alignmentField.enum).toEqual(getEnumValues(entityDef.fields.alignment.enum));
        }
    });

    it('exposes relation form schemas keyed by entity route', async () => {
        const res = await request(app)
            .get('/api/meta')
            .set('Authorization', bearerToken());

        expect(res.status).toBe(200);
        expect(res.body.relationsByEntityRoute).toBeDefined();

        const characterRelations = res.body.relationsByEntityRoute.characters;
        expect(Array.isArray(characterRelations)).toBe(true);

        const itemsRelation = characterRelations.find((relation) => relation.relatedRoute === 'items');
        expect(itemsRelation).toMatchObject({
            relationName: 'CharacterItem',
            kind: 'relationship',
            timeline: true,
            relatedEntityRoute: 'items',
            relatedEntityLabel: 'Items',
        });

        const fieldNames = itemsRelation.fields.map((field) => field.name);
        expect(fieldNames).toEqual(
            expect.arrayContaining(['timeline', 'short_description'])
        );

        const selfRelation = characterRelations.find((relation) => relation.relatedRoute === 'characters' && relation.relationName === 'CharacterRelationship');
        expect(selfRelation).toMatchObject({
            relationName: 'CharacterRelationship',
            kind: 'relationship',
            timeline: true,
            relatedEntityRoute: 'characters',
        });
        expect(selfRelation.fields.find(field => field.name === 'visibility_direction')).toMatchObject({
            hidden: true, enum: ['first_to_second'],
        });
    });

    it('exposes the shared date system for era/calendar-aware date fields', async () => {
        const res = await request(app)
            .get('/api/meta')
            .set('Authorization', bearerToken());

        expect(res.status).toBe(200);
        expect(res.body.dateSystem).toBeDefined();
        expect(typeof res.body.dateSystem.daysPerYear).toBe('number');
        expect(Array.isArray(res.body.dateSystem.eras)).toBe(true);
        expect(res.body.dateSystem.eras.length).toBeGreaterThan(0);
        expect(Array.isArray(res.body.dateSystem.calendars)).toBe(true);
        expect(res.body.dateSystem.calendars.length).toBeGreaterThan(0);
    });
});
