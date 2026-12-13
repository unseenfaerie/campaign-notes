import { strict as assert } from 'node:assert'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import { createServer } from 'vite'

let server
let EntityDetailView
let EntityCreateView
let auth
let getAliases
let role = 'dm'
let requests = []
let failAliasCreation = false
let failArticleSave = false
const originalFetch = globalThis.fetch
const originalDocument = globalThis.document
const originalLocalStorage = globalThis.localStorage

const fields = [
    { name: 'id', type: 'string', primary: true, required: true },
    { name: 'name', type: 'string', required: true, proposable: true },
    { name: 'type', type: 'string', proposable: true },
    { name: 'short_description', type: 'string', required: true, proposable: true },
    { name: 'details', type: 'string', required: true, expository: true, proposable: true },
]
const entity = { id: 'hero', name: 'Hero', type: 'Warrior', short_description: 'A hero', details: '' }

before(async () => {
    globalThis.document = { title: 'Wiki' }
    globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} }
    globalThis.fetch = async (url, options) => {
        if (url === '/api/auth/token') return Response.json({ accessToken: 'test' })
        if (url === '/api/auth/me') return Response.json({ id: 'user', username: 'user', role, anchoredCharacterIds: [] })
        requests.push({ url, options })
        if (url.startsWith('/api/aliases?')) return Response.json([])
        if (url === '/api/aliases') {
            if (failAliasCreation) return Response.json({ error: 'Could not create alias' }, { status: 500 })
            return Response.json({ id: 42, ...JSON.parse(options.body) })
        }
        if (url.startsWith('/api/aliases/')) return Response.json({ deleted: 1 })
        if (url.endsWith('/articles')) {
            if (failArticleSave) return Response.json({ error: 'Could not save articles' }, { status: 500 })
            return Response.json(JSON.parse(options.body))
        }
        if (role === 'dm') return Response.json({ record: { ...entity, ...JSON.parse(options.body) } })
        return Response.json({ id: 1, proposedById: 'user', proposedChanges: JSON.parse(options.body) })
    }
    server = await createServer({
        root: fileURLToPath(new URL('..', import.meta.url)),
        cacheDir: 'node_modules/.vite-entity-detail-test',
        server: { middlewareMode: true, hmr: false },
        appType: 'custom',
    })
    EntityDetailView = (await server.ssrLoadModule('/src/views/EntityDetailView.vue')).default
    EntityCreateView = (await server.ssrLoadModule('/src/views/EntityCreateView.vue')).default
    auth = (await server.ssrLoadModule('/src/stores/auth.ts')).useAuthStore()
    getAliases = (await server.ssrLoadModule('/src/services/domainService.ts')).getAliases
})

after(async () => {
    globalThis.fetch = originalFetch
    globalThis.document = originalDocument
    globalThis.localStorage = originalLocalStorage
    await server?.close()
})

async function renderDetail(section, overrides = {}, existingAliases = [], relatedSetup = null, editorSetup = null, entityRoute = 'characters') {
    let editor
    const component = {
        ...EntityDetailView,
        setup(props, context) {
            editor = EntityDetailView.setup(props, context)
            editor.loading.value = false
            editor.fullData.value = { entity: { ...entity, ...overrides }, related: {} }
            editor.entitySchema.value = { name: 'Character', label: 'Characters', fields }
            editor.aliases.value = existingAliases
            if (relatedSetup) {
                editor.relatedSections.value = relatedSetup.sections
                editor.relationSchemas.value = relatedSetup.schemas
                if (relatedSetup.collapsed) editor.setArticlesExpanded(false)
            }
            if (section) editor.startEdit(section)
            if (editorSetup) editorSetup(editor)
            return editor
        },
    }
    const router = createRouter({
        history: createMemoryHistory(),
        routes: [{ path: '/:entityRoute/:id', name: 'entity-detail', component, props: true }],
    })
    const app = createSSRApp({ render: () => h(RouterView) })
    app.use(router)
    await router.push(`/${entityRoute}/hero`)
    await router.isReady()
    const html = await renderToString(app)
    return { html, editor }
}

test('shows relationship heading fields once, preserves other facts, and follows proposal view', async () => {
    role = 'dm'
    await auth.login('user', 'password')
    const record = {
        id: 'ally', name: 'Ally',
        relationship: {
            relationAnchorIndex: 0, visibility_direction: 'first_to_second',
            relationship_type: 'friend', standing: 'Trusted', short_description: 'Old friends',
            pendingProposal: { id: 1, proposedById: 'other', proposedByUsername: 'Other', proposedChanges: { relationship_type: 'rival' } },
        },
    }
    const setup = {
        sections: { outgoing: [['characters', [record]]], incoming: [] },
        schemas: [{
            relatedRoute: 'characters', relatedEntityLabel: 'Characters', kind: 'relationship',
            heading: { field: 'relationship_type' },
            fields: [
                { name: 'relationship_type', type: 'string', enum: ['friend', 'rival'] },
                { name: 'standing', type: 'string' },
                { name: 'short_description', type: 'string', expository: true },
            ],
        }],
    }
    const proposed = await renderDetail(null, {}, [], setup)
    assert.match(proposed.html, /Ally<\/a>\s*<small>\s*\(Rival\)/)
    assert.doesNotMatch(proposed.html, /<dt>Relationship Type<\/dt>/)
    assert.match(proposed.html, /<dt>Standing<\/dt><dd>.*?Trusted.*?<\/dd>/)
    assert.match(proposed.html, /Old friends/)
    const accepted = await renderDetail(null, {}, [], setup, (editor) => {
        editor.setViewMode(editor.recordKey('outgoing', 'characters', record, 0), 'accepted')
    })
    assert.match(accepted.html, /Ally<\/a>\s*<small>\s*\(Friend\)/)

    const key = proposed.editor.recordKey('outgoing', 'characters', record, 0)
    proposed.editor.setViewMode(key, 'accepted')
    assert.equal(proposed.editor.relationHeading('characters', record, key), 'Friend')
    proposed.editor.setViewMode(key, 'proposed')
    assert.equal(proposed.editor.relationHeading('characters', record, key), 'Rival')
    assert.equal(proposed.editor.relationHeading('characters', { ...record, locked: true }, key), '')
    assert.equal(proposed.editor.relationHeading('characters', { ...record, relationship: { relationship_type: '  ' } }, key), '')
})

test('shows alphabetically aligned classes and levels in relation headings', async () => {
    role = 'dm'
    await auth.login('user', 'password')
    const mage = {
        id: 'mage', name: 'Magic User', relationship: { level: 4, visibility_direction: 'both' },
    }
    const fighter = { id: 'fighter', name: 'Fighter', relationship: { level: 5, visibility_direction: 'both' } }
    const setup = {
        sections: { outgoing: [['classes', [mage, fighter]]], incoming: [] },
        schemas: [{ relatedRoute: 'classes', relatedEntityLabel: 'Classes', kind: 'relationship', heading: { field: 'level' },
            fields: [{ name: 'level', type: 'number' }] }],
    }
    const { html } = await renderDetail(null, {}, [], setup, (editor) => {
        editor.fullData.value.related = { classes: [mage, fighter] }
    })
    assert.match(html, /Fighter<\/a>.*?<span>\/<\/span><a[^>]*>Magic User<\/a>/)
    assert.match(html, /<dt>Level<\/dt><dd>5\/4<\/dd>/)
    assert.match(html, /Magic User<\/a>\s*<small>\s*\(Level 4\)/)
    assert.match(html, /Fighter<\/a>\s*<small>\s*\(Level 5\)/)
    assert.equal((html.match(/<dt>Level<\/dt>/g) ?? []).length, 1)
})

test('shows class levels from the class perspective without exposing locked records', async () => {
    role = 'dm'
    await auth.login('user', 'password')
    const hero = { id: 'hero', name: 'Hero', relationship: { level: 4, visibility_direction: 'both' } }
    const setup = {
        sections: { outgoing: [['characters', [hero]]], incoming: [] },
        schemas: [{ relatedRoute: 'characters', relatedEntityLabel: 'Characters', kind: 'relationship',
            heading: { field: 'level' }, fields: [{ name: 'level', type: 'number' }] }],
    }
    const { html, editor } = await renderDetail(null, {}, [], setup, null, 'classes')
    assert.match(html, /Hero<\/a>\s*<small>\s*\(Level 4\)/)
    assert.equal(editor.relationHeading('characters', { ...hero, locked: true }, 'key'), '')
})

test('shows only field values from either perspective and retains editing of heading fields', async () => {
    role = 'dm'
    await auth.login('user', 'password')
    const schema = {
        relatedRoute: 'organizations', relatedEntityLabel: 'Organizations', kind: 'relationship',
        anchorMemberIndex: 0, heading: { field: 'role' },
        fields: [{ name: 'role', type: 'string', proposable: true }, { name: 'short_description', type: 'string', expository: true }],
    }
    const guild = { id: 'guild', name: 'Guild', relationship: { relationAnchorIndex: 0, visibility_direction: 'both', role: 'Dragonbait', short_description: 'A member' } }
    const setup = { sections: { outgoing: [['organizations', [guild]]], incoming: [] }, schemas: [schema] }
    const { html, editor } = await renderDetail(null, {}, [], setup)
    assert.match(html, /Guild<\/a>\s*<small>\s*\(Dragonbait\)/)
    assert.doesNotMatch(html.slice(html.indexOf('<article class="related-record">')), /<dt>Role<\/dt>|class="entity-facts"/)
    const key = editor.recordKey('outgoing', 'organizations', guild, 0)
    const editing = await renderDetail(null, {}, [], setup, (state) => state.startEditRelation('organizations', guild, key))
    assert.match(editing.html, /id="edit-relation-outgoing-organizations-0-role"/)

    const reverse = await renderDetail(null, {}, [], {
        sections: { outgoing: [['characters', [{ id: 'ally', name: 'Ally', relationship: { relationAnchorIndex: 1, visibility_direction: 'both', role: 'Dragonbait' } }]]], incoming: [] },
        schemas: [{ ...schema, relatedRoute: 'characters', anchorMemberIndex: 1 }],
    }, null, 'organizations')
    assert.match(reverse.html, /Ally<\/a>\s*<small>\s*\(Dragonbait\)/)

    const incoming = { id: 'mentor', name: 'Mentor', relationship: { relationAnchorIndex: 1, relationship_type: 'student' } }
    editor.relationSchemas.value = [{ relatedRoute: 'characters', anchorMemberIndex: 0, heading: { field: 'relationship_type' }, fields: [{ name: 'relationship_type', enum: ['student'] }] }]
    assert.equal(editor.relationHeading('characters', incoming, 'incoming'), 'Student')

    editor.relationSchemas.value = [{ relatedRoute: 'deities', anchorMemberIndex: 0, heading: { field: 'relationship_type' }, fields: [{ name: 'relationship_type' }] }]
    assert.equal(editor.relationHeading('deities', { relationship: { relationship_type: 'patron' } }, 'deity'), 'Patron')
    assert.equal(editor.relationHeading('deities', { relationship: { relationAnchorIndex: 1, relationship_type: 'patron' } }, 'deity'), 'Patron')
})

test('renders directional heading labels for both orientations including locked targets', async () => {
    role = 'dm'
    await auth.login('user', 'password')
    for (const [route, labels] of [['places', ['Parent', 'Child']], ['events', ['Next', 'Previous']]]) {
        const records = [
            { id: 'first', name: 'First', relationship: { relationAnchorIndex: 0, visibility_direction: 'both' } },
            { id: 'second', name: 'Second', locked: true, relationship: { relationAnchorIndex: 1 } },
        ]
        const { html } = await renderDetail(null, {}, [], {
            sections: { outgoing: [[route, records]], incoming: [] },
            schemas: [{ relatedRoute: route, relatedEntityLabel: route, kind: 'simple', anchorMemberIndex: 0, heading: { labels }, fields: [] }],
        }, null, route)
        assert.match(html, new RegExp(`First</a>\\s*<small>\\s*\\(${labels[0]}\\)`))
        assert.match(html, new RegExp(`Second</a>\\s*<small>\\s*\\(${labels[1]}\\)`))
    }
})

test('renders flat related type sections and keeps incoming relations distinct', async () => {
    role = 'dm'
    await auth.login('user', 'password')
    const schema = (route, label) => ({
        relatedRoute: route, relatedEntityLabel: label, kind: 'relationship', fields: [],
    })
    const record = (id, name) => ({
        id, name, relationship: { visibility_direction: 'both', relationAnchorIndex: 0 },
    })
    const { html, editor } = await renderDetail(null, {}, [], {
        sections: {
            outgoing: [['characters', [record('ally', 'Ally')]], ['organizations', [record('guild', 'Guild')]]],
            incoming: [['characters', [record('rival', 'Rival')]]],
        },
        schemas: [schema('characters', 'Characters'), schema('organizations', 'Organizations'), schema('places', 'Places')],
    })
    assert.match(html, /class="collapsible article-section detail-article-section related-entity-section"[^>]*>.*Related Characters/s)
    assert.match(html, /class="entity-overview entity-detail-overview">.*?class="entity-facts".*?class="entity-detail-content">.*?class="entity-short-description".*?Related Characters/s)
    assert.match(html, /Related Organizations/)
    assert.match(html, /Related Characters \(Incoming\)/)
    assert.doesNotMatch(html, />Related Data<|>Incoming Related Data</)
    const sectionTags = [...html.matchAll(/<details class="collapsible article-section detail-article-section related-entity-section"[^>]*>/g)]
    assert.equal(sectionTags.length, 3)
    assert.ok(sectionTags.every(([tag]) => /\sopen(?:\s|>)/.test(tag)))
    assert.ok(html.indexOf('New Related Entity') > html.indexOf('Related Characters (Incoming)'))
    assert.match(html, /Related Characters<\/span><span class="badge">1<\/span>.*?<button[^>]*aria-label="Add related Characters"[^>]*aria-expanded="false"[^>]*>\s*\+\s*<\/button>/)
    assert.equal((html.match(/aria-label="Add related [^"]+"/g) || []).length, 2)
    assert.match(html, /class="is-collapsible section-heading-row related-record-heading".*aria-label="Collapse details".*Ally/s)
    editor.toggleAddForm('characters')
    assert.equal(editor.openAddFormRoute.value, 'characters')
    editor.toggleAddForm('characters')
    assert.equal(editor.openAddFormRoute.value, null)
    const key = editor.recordKey('outgoing', 'characters', record('ally', 'Ally'), 0)
    editor.toggleRecordCollapse(key)
    assert.equal(editor.isRecordCollapsed(key), true)
})

test('toggles a related record from its heading without intercepting controls or locked records', async () => {
    role = 'dm'
    await auth.login('user', 'password')
    const record = { id: 'ally', name: 'Ally', relationship: { relationAnchorIndex: 0 } }
    const { editor } = await renderDetail(null, {}, [], {
        sections: { outgoing: [['characters', [record]]], incoming: [] },
        schemas: [
            { relatedRoute: 'characters', relatedEntityLabel: 'Characters', kind: 'relationship', fields: [] },
            { relatedRoute: 'spells', relatedEntityLabel: 'Spells', kind: 'simple', fields: [] },
        ],
    })
    const key = editor.recordKey('outgoing', 'characters', record, 0)
    const originalElement = globalThis.Element
    class TestElement {
        constructor(interactive = false) { this.interactive = interactive }
        closest() { return this.interactive ? this : null }
    }
    globalThis.Element = TestElement
    try {
        editor.toggleRecordFromHeading({ target: new TestElement() }, record, key)
        assert.equal(editor.isRecordCollapsed(key), true)
        editor.toggleRecordFromHeading({ target: new TestElement(true) }, record, key)
        assert.equal(editor.isRecordCollapsed(key), true)
        editor.toggleRecordFromHeading({ target: new TestElement() }, { locked: true }, key)
        assert.equal(editor.isRecordCollapsed(key), true)
        editor.editingEntitySection.value = 'core'
        editor.toggleRecordFromHeading({ target: new TestElement() }, record, key)
        assert.equal(editor.isRecordCollapsed(key), true)
        editor.editingEntitySection.value = null
        editor.toggleRecordFromHeading({ target: new TestElement() }, record, key)
        assert.equal(editor.isRecordCollapsed(key), false)
    } finally {
        globalThis.Element = originalElement
    }
})

test('shows simple related entity descriptions and allows individual collapse', async () => {
    role = 'dm'
    await auth.login('user', 'password')
    const place = { id: 'town', name: 'Town', short_description: 'A *quiet* town', relationship: { relationAnchorIndex: 0 } }
    const spell = { id: 'spark', name: 'Spark', short_description: 'A magical spark', relationship: { relationAnchorIndex: 0 } }
    const locked = { id: 'hidden', name: 'Hidden', short_description: 'Secret description', locked: true }
    const relationship = { id: 'guild', name: 'Guild', short_description: 'Not relation metadata', relationship: { relationAnchorIndex: 0 } }
    const setup = {
        sections: {
            outgoing: [['places', [place, locked]], ['spells', [spell]], ['organizations', [relationship]]],
            incoming: [],
        },
        schemas: [
            { relatedRoute: 'places', relatedEntityLabel: 'Places', kind: 'simple', fields: [] },
            { relatedRoute: 'spells', relatedEntityLabel: 'Spells', kind: 'simple', fields: [] },
            { relatedRoute: 'organizations', relatedEntityLabel: 'Organizations', kind: 'relationship', fields: [] },
        ],
    }
    const { html, editor } = await renderDetail(null, {}, [], setup)
    assert.match(html, /aria-label="Collapse details".*?Town.*?A .*?<strong>.*?quiet.*?<\/strong>.*? town/s)
    assert.match(html, /aria-label="Collapse details".*?Spark.*?A magical spark/s)
    assert.doesNotMatch(html, /Secret description|Not relation metadata/)

    const placeKey = editor.recordKey('outgoing', 'places', place, 0)
    editor.toggleRecordCollapse(placeKey)
    assert.equal(editor.isRecordCollapsed(placeKey), true)
    editor.toggleRecordCollapse(placeKey)
    assert.equal(editor.isRecordCollapsed(placeKey), false)

    const collapsed = await renderDetail(null, {}, [], { ...setup, collapsed: true })
    assert.match(collapsed.html, /aria-label="Expand details".*?Town/s)
    assert.doesNotMatch(collapsed.html, /quiet|A magical spark/)
})

test('edits spell details separately from page exposition', async () => {
    role = 'dm'
    await auth.login('user', 'password')
    const values = { details: 'Spell details' }
    const { html } = await renderDetail(null, values)
    assert.match(html, /class="entity-short-description"[^>]*>.*?A hero/s)
    assert.doesNotMatch(html, /<dt>Short Description<\/dt>/)
    assert.match(html, /class="entity-detail-content">.*?class="entity-short-description".*?Details/s)
    assert.match(html, /class="collapsible-heading">Details<\/span>.*?aria-label="Edit Details".*?Spell details/s)

    const editing = await renderDetail('exposition', values)
    assert.doesNotMatch(editing.html, /id="edit-field-details"/)

    const details = await renderDetail(null, values, [], null, (editor) => editor.startEditExpositoryField('details'))
    assert.match(details.html, /<textarea[^>]*id="edit-field-details"[^>]*required/)
    assert.doesNotMatch(details.html, /id="edit-field-short_description"/)
    details.editor.editValues.value.details = 'Revised details'
    requests = []
    await details.editor.saveEdit()
    assert.deepEqual(JSON.parse(requests[0].options.body), { details: 'Revised details' })

    role = 'player'
    await auth.login('user', 'password')
    const player = await renderDetail(null, values)
    assert.match(player.html, /Spell details/)
    assert.doesNotMatch(player.html, /DM secret|Secret Dm Notes/)
})

test('renders the required entity summary as a textarea in the creation form', async () => {
    let form
    const component = {
        ...EntityCreateView,
        setup(props, context) {
            form = EntityCreateView.setup(props, context)
            form.loading.value = false
            form.schema.value = { name: 'Character', singularLabel: 'Character', fields }
            form.formValues.value = { id: 'hero', name: 'Hero', short_description: '  ', details: 'Details' }
            return form
        },
    }
    const router = createRouter({ history: createMemoryHistory(), routes: [] })
    const app = createSSRApp({ render: () => h(component, { entityRoute: 'characters' }) })
    app.use(router)
    const html = await renderToString(app)
    assert.match(html, /<textarea[^>]*id="create-field-short_description"[^>]*required/)
    assert.throws(() => form.buildPayload(), /Short Description is required/)
    form.formValues.value.short_description = ' A hero '
    assert.equal(form.buildPayload().short_description, 'A hero')
})

test('expands and collapses all exposition sections and related records', async () => {
    role = 'dm'
    await auth.login('user', 'password')
    const ally = { id: 'ally', name: 'Ally', relationship: { relationAnchorIndex: 0 } }
    const rival = { id: 'rival', name: 'Rival', relationship: { relationAnchorIndex: 1 } }
    const locked = { locked: true }
    const simple = { id: 'spell', name: 'Spell' }
    const { html, editor } = await renderDetail(null, { details: 'Story' }, [], {
        sections: {
            outgoing: [['characters', [ally, locked]], ['spells', [simple]]],
            incoming: [['characters', [rival]]],
        },
        schemas: [
            { relatedRoute: 'characters', relatedEntityLabel: 'Characters', kind: 'relationship', fields: [] },
            { relatedRoute: 'spells', relatedEntityLabel: 'Spells', kind: 'simple', fields: [] },
        ],
    })
    assert.match(html, /<header.*?aria-label="Article display".*?Expand all.*?Collapse all.*?Delete.*?<\/header>.*?A hero.*?Details.*?Related Characters/s)
    const sections = [{ open: true }, { open: true }, { open: false }]
    editor.entityDetailContent.value = {
        querySelectorAll: (selector) => {
            assert.equal(selector, 'details.detail-article-section')
            return sections
        },
    }
    editor.setArticlesExpanded(false)
    assert.ok(sections.every((section) => !section.open))
    const allyKey = editor.recordKey('outgoing', 'characters', ally, 0)
    const simpleKey = editor.recordKey('outgoing', 'spells', simple, 0)
    const rivalKey = editor.recordKey('incoming', 'characters', rival, 0)
    assert.deepEqual([...editor.collapsedRecordKeys.value], [allyKey, simpleKey, rivalKey])
    editor.toggleRecordCollapse(allyKey)
    assert.equal(editor.isRecordCollapsed(allyKey), false)
    editor.setArticlesExpanded(true)
    assert.ok(sections.every((section) => section.open))
    assert.equal(editor.collapsedRecordKeys.value.size, 0)

    const empty = await renderDetail()
    assert.doesNotMatch(empty.html, /aria-label="Article display"/)
    const lockedEntity = await renderDetail(null, { locked: true, details: 'Story' })
    assert.doesNotMatch(lockedEntity.html, /aria-label="Article display"/)
    role = 'player'
    await auth.login('user', 'password')
    const player = await renderDetail(null, { details: 'Story' })
    assert.match(player.html, /<header.*?aria-label="Article display".*?<\/header>/s)
    assert.doesNotMatch(player.html, /<header.*?>\s*Delete\s*<\/button>.*?<\/header>/s)
})

test('places the editor beside the name even without additional exposition and hides it for locked entities', async () => {
    role = 'dm'
    await auth.login('user', 'password')
    const { html } = await renderDetail(null, {}, [{ id: 1, alias: 'The Lantern' }])
    assert.match(html, /<div class="inline-edit-heading entity-name-row"><h1>Hero<\/h1><button[^>]*aria-label="Edit name and exposition"/)
    assert.match(html, /<p class="aliases-list"><em>A\.K\.A The Lantern<\/em><\/p>/)
    assert.doesNotMatch(html, /<h3>Exposition<\/h3>/)
    assert.doesNotMatch(html, />\s*Add Alias\s*</)
    const noAliases = await renderDetail()
    assert.match(noAliases.html, /<div class="inline-edit-heading entity-name-row"><h1>Hero<\/h1><button[^>]*aria-label="Edit name and exposition"/)
    const locked = await renderDetail(null, { locked: true })
    assert.doesNotMatch(locked.html, /Edit name and exposition/)
})

test('hides empty main content while keeping article creation available to editors', async () => {
    role = 'dm'
    await auth.login('user', 'password')
    const empty = await renderDetail(null, { articles: [] })
    assert.doesNotMatch(empty.html, /Main Content/)
    assert.match(empty.html, /aria-label="Add article"[^>]*>\s*Add article\s*<\/button>/)
    empty.editor.startEditArticle()
    assert.equal(empty.editor.draftArticles.value.length, 1)

    const locked = await renderDetail(null, { locked: true })
    assert.doesNotMatch(locked.html, /Main Content|aria-label="Add article"/)
})

test('edits one article at a time and proposes its reordered collection', async () => {
    role = 'player'
    await auth.login('user', 'password')
    const articles = [
        { id: 'one', title: 'Early years', body: 'A beginning' },
        { id: 'two', title: 'Later years', body: 'A continuation' },
    ]
    const display = await renderDetail(null, { articles })
    assert.match(display.html, /Main Content<\/span><span class="badge">2<\/span>.*?aria-label="Add article".*?\+.*?Early years.*Edit Early years.*A beginning.*Later years.*Edit Later years.*A continuation/s)
    const { editor, html } = await renderDetail(null, { articles }, [], null, (editor) => editor.startEditArticle('two'))
    assert.match(html, /aria-label="Edit Early years"[^>]*disabled/)
    assert.match(html, /Article title.*Later years.*Article text/s)
    assert.doesNotMatch(html, /> Private<\/label>/)
    assert.match(html, /aria-label="Add article"[^>]*disabled/)
    editor.startEditArticle('one')
    assert.equal(editor.editingArticleId.value, 'two')
    editor.moveArticle(1, -1)
    editor.draftArticles.value[0].body = 'Updated'
    requests = []
    await editor.saveEdit()
    assert.deepEqual(JSON.parse(requests[0].options.body), {
        articles: [
            { id: 'two', title: 'Later years', body: 'Updated' },
            { id: 'one', title: 'Early years', body: 'A beginning' },
        ],
    })
})

test('allows only DMs to change article privacy and saves it', async () => {
    role = 'dm'
    await auth.login('user', 'password')
    const articles = [{ id: 'secret', title: 'Secret DM Notes', body: 'Hidden', is_private: true }]
    const { editor, html } = await renderDetail(null, { articles }, [], null, (state) => state.startEditArticle('secret'))
    assert.match(html, /Move down<\/button>\s*<label><input(?=[^>]*type="checkbox")(?=[^>]*checked)[^>]*> Private<\/label>/)
    editor.draftArticles.value[0].is_private = false
    requests = []
    await editor.saveEdit()
    assert.deepEqual(JSON.parse(requests[0].options.body), [{ ...articles[0], is_private: false }])
})

test('marks private article headings while leaving public headings unchanged', async () => {
    role = 'dm'
    await auth.login('user', 'password')
    const articles = [
        { id: 'public', title: 'History', body: 'Known', is_private: false },
        { id: 'private', title: 'Secret DM Notes', body: 'Hidden', is_private: true },
    ]
    const { html } = await renderDetail(null, { articles })
    assert.match(html, /class="collapsible-heading">History\s*<!----><\/span>/)
    assert.match(html, /class="[^"]*private-article-heading[^"]*">\s*Secret DM Notes\s*<span class="badge">Private<\/span>/)
})

test('shows private articles in the DM proposed view without treating them as proposed deletions', async () => {
    role = 'dm'
    await auth.login('user', 'password')
    const articles = [
        { id: 'public', title: 'History', body: 'Original', is_private: false },
        { id: 'secret', title: 'Secret DM Notes', body: 'Hidden', is_private: true },
    ]
    const proposal = { id: 7, proposedById: 'player', proposedChanges: {
        articles: [{ id: 'public', title: 'History', body: 'Updated', is_private: false }],
    } }
    const { html } = await renderDetail(null, { articles, pendingProposal: proposal })
    assert.match(html, /History.*?Updated.*?Secret DM Notes.*?Hidden/s)
})

test('shows independent accepted stamps in the core box and each article, including proposed views', async () => {
    role = 'player'
    await auth.login('user', 'password')
    const articles = [
        { id: 'one', title: 'History', body: 'Original', last_edited_by: 'Alice', last_edited_at: '2026-01-01T00:00:00Z' },
        { id: 'two', title: 'Legends', body: 'More', last_edited_by: 'Bob', last_edited_at: '2026-01-02T00:00:00Z' },
    ]
    const proposal = {
        id: 7, proposedById: 'user',
        proposedChanges: { articles: [{ id: 'one', title: 'History', body: 'Draft' }, { id: 'new', title: 'New', body: 'Draft' }] },
    }
    const { html, editor } = await renderDetail(null, {
        articles, last_edited_by: 'CoreEditor', last_edited_at: '2026-01-03T00:00:00Z', pendingProposal: proposal,
    })
    assert.match(html, /class="entity-facts".*?Last edited by CoreEditor.*?class="entity-detail-content"/s)
    assert.match(html, /History.*?Draft.*?Last edited by Alice.*?New.*?Draft/s)
    assert.doesNotMatch(html, /Last edited by Bob/)
    editor.startEditArticle('one')
    editor.draftArticles.value[0].body = 'Updated'
    requests = []
    await editor.saveEdit()
    assert.deepEqual(JSON.parse(requests[0].options.body).changes.articles, [
        { id: 'one', title: 'History', body: 'Updated' }, { id: 'new', title: 'New', body: 'Draft' },
    ])
    const accepted = await renderDetail(null, { articles, pendingProposal: proposal }, [], null,
        (state) => state.setViewMode('entity', 'accepted'))
    assert.match(accepted.html, /History.*?Last edited by Alice.*?Legends.*?Last edited by Bob/s)
})

test('adds, validates, removes and cancels articles without changing saved data prematurely', async () => {
    role = 'dm'
    await auth.login('user', 'password')
    const articles = [{ id: 'one', title: 'History', body: 'Original' }]
    const { editor } = await renderDetail(null, { articles })
    editor.startEditArticle()
    assert.equal(editor.entityEditDirty.value, true)
    const added = editor.draftArticles.value[0]
    assert.ok(added.id)
    assert.equal(editor.draftArticles.value[1].id, 'one')
    added.title = '  '
    added.body = 'Body'
    requests = []
    await editor.saveEdit()
    assert.match(editor.saveError.value, /title and text are required/)
    assert.equal(requests.length, 0)
    added.title = 'New story'
    editor.cancelEdit()
    assert.deepEqual(editor.fullData.value.entity.articles, articles)

    editor.startEditArticle()
    editor.draftArticles.value[0].title = 'New story'
    editor.draftArticles.value[0].body = 'Body'
    await editor.saveEdit()
    assert.equal(requests[0].url, '/api/characters/hero/articles')
    assert.equal(editor.fullData.value.entity.articles[0].title, 'New story')
    editor.startEditArticle('one')
    editor.articleMarkedForRemoval.value = true
    assert.equal(editor.entityEditDirty.value, true)
    editor.articleMarkedForRemoval.value = false
    assert.equal(editor.entityEditDirty.value, false)
    editor.articleMarkedForRemoval.value = true
    editor.cancelEdit()
    assert.equal(editor.fullData.value.entity.articles.length, 2)
    editor.startEditArticle('one')
    editor.articleMarkedForRemoval.value = true
    requests = []
    await editor.saveEdit()
    assert.deepEqual(JSON.parse(requests[0].options.body), [editor.fullData.value.entity.articles[0]])
    assert.equal(editor.fullData.value.entity.articles[0].title, 'New story')
})

test('keeps failed article saves editable and protects unsaved changes', async () => {
    role = 'dm'
    await auth.login('user', 'password')
    const articles = [{ id: 'one', title: 'History', body: 'Original' }]
    const { editor } = await renderDetail(null, { articles })
    const section = { open: false }
    editor.startEditArticle('one', { currentTarget: { closest: () => section } })
    assert.equal(section.open, true)
    editor.draftArticles.value[0].body = 'Edited'
    const previousWindow = globalThis.window
    globalThis.window = { confirm: () => false }
    try {
        assert.equal(editor.confirmLeaveEntityEdit(), false)
        const event = { preventDefault() { this.prevented = true }, returnValue: undefined }
        editor.warnBeforeUnload(event)
        assert.equal(event.prevented, true)
    } finally {
        globalThis.window = previousWindow
    }
    failArticleSave = true
    try {
        await editor.saveEdit()
        assert.match(editor.saveError.value, /Could not save articles/)
        assert.equal(editor.editingArticleId.value, 'one')
        assert.equal(editor.fullData.value.entity.articles[0].body, 'Original')
    } finally {
        failArticleSave = false
    }
    await editor.saveEdit()
    assert.equal(editor.fullData.value.entity.articles[0].body, 'Edited')
})

test('amends the author proposal using proposed articles and locks other editors', async () => {
    role = 'player'
    await auth.login('user', 'password')
    const articles = [{ id: 'one', title: 'Accepted', body: 'Original' }]
    const proposedArticles = [
        { id: 'one', title: 'Proposed', body: 'Draft' },
        { id: 'two', title: 'Added', body: 'More' },
    ]
    const proposal = { id: 7, proposedById: 'user', proposedChanges: { articles: proposedArticles, name: 'Proposed name' }, baseSnapshot: { ...entity, articles } }
    const { editor, html } = await renderDetail(null, { articles, pendingProposal: proposal }, [], null, (editor) => {
        editor.setViewMode('entity', 'accepted')
        editor.startEditArticle('one')
    })
    assert.match(html, /type="checkbox"[^>]*disabled[^>]*>[\s\S]*Show proposed changes/)
    assert.match(html, /class="proposal-banner">[\s\S]*Show proposed changes/)
    assert.match(html, /class="button-group">[\s\S]*Show proposed changes[\s\S]*Revoke/)
    assert.equal(editor.getViewMode('entity'), 'proposed')
    assert.equal(editor.draftArticles.value[0].title, 'Proposed')
    editor.startEditExpositoryField('details')
    assert.equal(editor.editingEntitySection.value, 'article')
    editor.draftArticles.value[0].body = 'Updated draft'
    requests = []
    await editor.saveEdit()
    assert.deepEqual(JSON.parse(requests[0].options.body), {
        proposalId: 7,
        changes: { articles: [{ ...proposedArticles[0], body: 'Updated draft' }, proposedArticles[1]] },
    })

    const otherAuthor = await renderDetail(null, { articles, pendingProposal: { ...proposal, proposedById: 'other' } })
    assert.match(otherAuthor.html, /Main Content<\/span><span class="badge">2<\/span>/)
    assert.doesNotMatch(otherAuthor.html, /Edit Accepted|Edit Proposed|Add article/)
    const accepted = await renderDetail(null, { articles, pendingProposal: { ...proposal, proposedById: 'other' } }, [], null,
        (editor) => editor.setViewMode('entity', 'accepted'))
    assert.match(accepted.html, /Main Content<\/span><span class="badge">1<\/span>/)
    const removed = await renderDetail(null, {
        articles, pendingProposal: { ...proposal, proposedChanges: { articles: [] } },
    }, [], null, (editor) => editor.setViewMode('entity', 'accepted'))
    assert.match(removed.html, /aria-label="Edit Accepted"[^>]*disabled/)
    removed.editor.startEditArticle('one')
    assert.equal(removed.editor.editingEntitySection.value, null)
})

test('stages alias changes under Name and saves them with entity edits', async () => {
    role = 'dm'
    await auth.login('user', 'password')
    const { editor, html } = await renderDetail('exposition', {}, [
        { id: 1, alias: 'The Lantern' }, { id: 2, alias: 'Old Name' },
    ])
    assert.match(html, /id="edit-field-name".*<label for="new-alias-input">Aliases<\/label>.*The Lantern.*aria-label="Remove alias The Lantern".*id="edit-field-short_description"/s)
    editor.draftAliases.value.splice(1, 1)
    editor.newAliasValue.value = ' New Name '
    assert.equal(editor.entityEditDirty.value, true)
    editor.editValues.value.name = 'Renamed'
    requests = []
    await editor.saveEdit()
    assert.deepEqual(requests.map(({ url, options }) => [url, options.method]), [
        ['/api/characters/hero', 'PATCH'], ['/api/aliases/2', 'DELETE'], ['/api/aliases', 'POST'],
    ])
    assert.deepEqual(JSON.parse(requests[2].options.body), {
        entity_type: 'character', entity_id: 'hero', alias: 'New Name', is_public: false,
    })
    assert.deepEqual(editor.aliases.value.map(({ id, alias }) => ({ id, alias })), [
        { id: 1, alias: 'The Lantern' }, { id: 42, alias: 'New Name' },
    ])
    assert.equal(editor.editingEntitySection.value, null)

    role = 'player'
    await auth.login('user', 'password')
    const player = await renderDetail('exposition', {}, [{ id: 1, alias: 'The Lantern' }])
    assert.doesNotMatch(player.html, /id="new-alias-input"|Remove alias/)
})

test('keeps unsaved aliases available for retry after a partial save', async () => {
    role = 'dm'
    await auth.login('user', 'password')
    const { editor } = await renderDetail('exposition', {}, [{ id: 1, alias: 'Old Name' }])
    editor.draftAliases.value.splice(0, 1)
    editor.newAliasValue.value = 'New Name'
    editor.editValues.value.name = 'Renamed'
    requests = []
    failAliasCreation = true
    await editor.saveEdit()
    assert.match(editor.saveError.value, /Some changes were saved.*Could not create alias/)
    assert.equal(editor.entityEditDirty.value, true)
    assert.deepEqual(editor.aliases.value, [])
    failAliasCreation = false
    requests = []
    await editor.saveEdit()
    assert.deepEqual(requests.map(({ url }) => url), ['/api/aliases'])
    assert.equal(editor.editingEntitySection.value, null)
})

test('rejects duplicate aliases and discards staged changes on cancel', async () => {
    role = 'dm'
    await auth.login('user', 'password')
    const { editor } = await renderDetail('exposition', {}, [{ id: 1, alias: 'Lantern' }])
    editor.newAliasValue.value = ' Lantern '
    assert.equal(editor.addDraftAlias(), false)
    assert.match(editor.aliasInputError.value, /already listed/)
    editor.newAliasValue.value = 'Another'
    assert.equal(editor.addDraftAlias(), true)
    editor.draftAliases.value.splice(0, 1)
    editor.cancelEdit()
    editor.startEdit('exposition')
    assert.deepEqual(editor.draftAliases.value, [{ id: 1, alias: 'Lantern' }])
    assert.equal(editor.newAliasValue.value, '')
    assert.equal(editor.entityEditDirty.value, false)
})

test('uses the manifest entity name and route for irregular plurals', async () => {
    role = 'dm'
    await auth.login('user', 'password')
    requests = []
    await getAliases('deities', 'hero')
    assert.equal(requests[0].url, '/api/aliases?entity_type=deities&entity_id=hero')
    const { editor } = await renderDetail('exposition')
    editor.entitySchema.value.name = 'Deity'
    editor.newAliasValue.value = 'Divine Name'
    requests = []
    await editor.saveEdit()
    assert.equal(JSON.parse(requests[0].options.body).entity_type, 'deity')
})

test('allows only the proposal author to amend a proposed name and exposition', async () => {
    role = 'player'
    await auth.login('user', 'password')
    const proposal = { id: 7, proposedById: 'user', proposedChanges: { name: 'Proposed' }, baseSnapshot: entity }
    const { editor, html } = await renderDetail('exposition', { pendingProposal: proposal })
    assert.match(html, /id="edit-field-name"[^>]*value="Proposed"/)
    editor.editValues.value.name = 'Revised'
    requests = []
    await editor.saveEdit()
    assert.equal(requests[0].options.method, 'PATCH')
    assert.deepEqual(JSON.parse(requests[0].options.body), { proposalId: 7, changes: { name: 'Revised' } })

    const otherAuthor = await renderDetail(null, { pendingProposal: { ...proposal, proposedById: 'other' } })
    assert.doesNotMatch(otherAuthor.html, /Edit name and exposition/)
})

test('groups name with exposition and saves or proposes both without including core fields', async () => {
    for (role of ['dm', 'player']) {
        await auth.login('user', 'password')
        requests = []
        const { html, editor } = await renderDetail('exposition')
        assert.match(html, /<input[^>]*id="edit-field-name"[^>]*type="text"/)
        assert.match(html, /<textarea[^>]*id="edit-field-short_description"/)
        assert.doesNotMatch(html, /id="edit-field-type"/)
        editor.editValues.value.name = 'Renamed'
        editor.editValues.value.short_description = 'Updated'
        await editor.saveEdit()
        assert.equal(requests.length, 1)
        assert.equal(requests[0].url, `/api/characters/hero${role === 'dm' ? '' : '/propose'}`)
        assert.equal(requests[0].options.method, role === 'dm' ? 'PATCH' : 'POST')
        assert.deepEqual(JSON.parse(requests[0].options.body), { name: 'Renamed', short_description: 'Updated' })

        const core = await renderDetail('core')
        assert.match(core.html, /id="edit-field-type"/)
        assert.doesNotMatch(core.html, /id="edit-field-name"/)
        assert.doesNotMatch(core.html, /id="edit-field-short_description"/)
    }
})
