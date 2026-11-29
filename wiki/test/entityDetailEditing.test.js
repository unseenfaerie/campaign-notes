import { strict as assert } from 'node:assert'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import { createServer } from 'vite'

let server
let EntityDetailView
let auth
let getAliases
let role = 'dm'
let requests = []
let failAliasCreation = false
const originalFetch = globalThis.fetch
const originalDocument = globalThis.document
const originalLocalStorage = globalThis.localStorage

const fields = [
    { name: 'id', type: 'string', primary: true, required: true },
    { name: 'name', type: 'string', required: true, proposable: true },
    { name: 'type', type: 'string', proposable: true },
    { name: 'short_description', type: 'string', required: true, expository: true, proposable: true },
    { name: 'long_explanation', type: 'string', expository: true, proposable: true },
    { name: 'secret_dm_notes', type: 'string', expository: true, dmOnly: true },
]
const entity = { id: 'hero', name: 'Hero', type: 'Warrior', short_description: 'A hero', long_explanation: '', secret_dm_notes: '' }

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
    auth = (await server.ssrLoadModule('/src/stores/auth.ts')).useAuthStore()
    getAliases = (await server.ssrLoadModule('/src/services/domainService.ts')).getAliases
})

after(async () => {
    globalThis.fetch = originalFetch
    globalThis.document = originalDocument
    globalThis.localStorage = originalLocalStorage
    await server?.close()
})

async function renderDetail(section, overrides = {}, existingAliases = [], relatedSetup = null) {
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
            }
            if (section) editor.startEdit(section)
            return editor
        },
    }
    const router = createRouter({
        history: createMemoryHistory(),
        routes: [{ path: '/:entityRoute/:id', name: 'entity-detail', component, props: true }],
    })
    const app = createSSRApp({ render: () => h(RouterView) })
    app.use(router)
    await router.push('/characters/hero')
    await router.isReady()
    const html = await renderToString(app)
    return { html, editor }
}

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
    assert.match(html, /class="collapsible article-section related-entity-section"[^>]*>.*Related Characters/s)
    assert.match(html, /Related Organizations/)
    assert.match(html, /Related Characters \(Incoming\)/)
    assert.doesNotMatch(html, />Related Data<|>Incoming Related Data</)
    const sectionTags = [...html.matchAll(/<details class="collapsible article-section related-entity-section"[^>]*>/g)]
    assert.equal(sectionTags.length, 3)
    assert.ok(sectionTags.every(([tag]) => /\sopen(?:\s|>)/.test(tag)))
    assert.ok(html.indexOf('New Related Entity') > html.indexOf('Related Characters (Incoming)'))
    assert.match(html, /Related Characters<\/span><span class="badge">1<\/span>.*?<button[^>]*aria-label="Add related Characters"[^>]*aria-expanded="false"[^>]*>\s*\+\s*<\/button>/)
    assert.equal((html.match(/class="related-section-add-button"/g) || []).length, 2)
    assert.match(html, /class="section-heading-row related-record-heading".*aria-label="Collapse details".*Ally/s)
    editor.toggleAddForm('characters')
    assert.equal(editor.openAddFormRoute.value, 'characters')
    editor.toggleAddForm('characters')
    assert.equal(editor.openAddFormRoute.value, null)
    const key = editor.recordKey('outgoing', 'characters', record('ally', 'Ally'), 0)
    editor.toggleRecordCollapse(key)
    assert.equal(editor.isRecordCollapsed(key), true)
})

test('places the editor beside the name even without additional exposition and hides it for locked entities', async () => {
    role = 'dm'
    await auth.login('user', 'password')
    const { html } = await renderDetail(null, {}, [{ id: 1, alias: 'The Lantern' }])
    assert.match(html, /<h1>Hero<\/h1>.*A\.K\.A The Lantern.*<button[^>]*aria-label="Edit name and exposition"/)
    assert.doesNotMatch(html, /<h3>Exposition<\/h3>/)
    assert.doesNotMatch(html, />\s*Add Alias\s*</)
    const noAliases = await renderDetail()
    assert.match(noAliases.html, /<h1>Hero<\/h1>.*<button[^>]*aria-label="Edit name and exposition"/)
    const locked = await renderDetail(null, { locked: true })
    assert.doesNotMatch(locked.html, /Edit name and exposition/)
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
        assert.equal(html.includes('edit-field-secret_dm_notes'), role === 'dm')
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
    }
})
