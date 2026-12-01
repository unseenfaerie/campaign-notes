import { strict as assert } from 'node:assert'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { createMemoryHistory, createRouter } from 'vue-router'
import { createServer } from 'vite'

let server
let App
let auth
let role = 'player'
let anchoredCharacterIds = []
let reloads = 0
const storage = new Map()
const originalFetch = globalThis.fetch
const originalLocalStorage = globalThis.localStorage
const originalWindow = globalThis.window

before(async () => {
    globalThis.localStorage = {
        getItem: key => storage.get(key) ?? null,
        setItem: (key, value) => storage.set(key, value),
        removeItem: key => storage.delete(key),
    }
    globalThis.window = { location: { reload: () => { reloads++ } } }
    globalThis.fetch = async url => {
        if (url === '/api/auth/token') return Response.json({ accessToken: 'test' })
        if (url === '/api/auth/me') {
            return Response.json({ id: 'user', username: 'user', role, anchoredCharacterIds })
        }
        if (url === '/api/meta') return Response.json({ entities: [] })
        if (url === '/api/auth/me/characters') return Response.json([])
        if (url === '/api/proposals') return Response.json([])
        throw new Error(`Unexpected request: ${url}`)
    }
    server = await createServer({
        root: fileURLToPath(new URL('..', import.meta.url)),
        cacheDir: 'node_modules/.vite-viewing-identity-test',
        server: { middlewareMode: true, hmr: false },
        appType: 'custom',
    })
    App = (await server.ssrLoadModule('/src/App.vue')).default
    auth = (await server.ssrLoadModule('/src/stores/auth.ts')).useAuthStore()
})

after(async () => {
    globalThis.fetch = originalFetch
    globalThis.localStorage = originalLocalStorage
    globalThis.window = originalWindow
    await server?.close()
})

async function renderNavigation(characters) {
    let shell
    const component = {
        ...App,
        setup(props, context) {
            shell = App.setup(props, context)
            shell.selectableCharacters.value = characters
            shell.entitySchemas.value = [{ route: 'characters', label: 'Characters', navigation: true }]
            return shell
        },
    }
    const router = createRouter({
        history: createMemoryHistory(),
        routes: [
            { path: '/', name: 'home', component: { render: () => null } },
            { path: '/characters', component: { render: () => null } },
            { path: '/:entityRoute/:id', name: 'entity-detail', component: { render: () => null } },
            { path: '/proposals', name: 'proposal-inbox', component: { render: () => null } },
            { path: '/admin/users', name: 'admin-users', component: { render: () => null } },
        ],
    })
    const app = createSSRApp({ render: () => h(component) })
    app.use(router)
    await router.push('/')
    await router.isReady()
    return { html: await renderToString(app), shell }
}

test('shows a single character above Home without a selector', async () => {
    storage.clear()
    role = 'player'
    anchoredCharacterIds = ['hero']
    await auth.login('user', 'password')
    const { html } = await renderNavigation([{ id: 'hero', name: 'Hero' }])

    assert.match(html, /href="\/characters\/hero" class="nav-link viewing-identity-label">Hero<\/a>/)
    assert.ok(html.indexOf('>Hero</a>') < html.indexOf('>Home</a>'))
    assert.ok(html.indexOf('>Home</a>') < html.indexOf('>Characters</a>'))
    assert.doesNotMatch(html, /<select/)
})

test('offers other characters and persists changes before reloading', async () => {
    storage.clear()
    role = 'player'
    anchoredCharacterIds = ['hero', 'ally']
    await auth.login('user', 'password')
    const { html, shell } = await renderNavigation([
        { id: 'hero', name: 'Hero' },
        { id: 'ally', name: 'Ally' },
    ])

    assert.ok(html.indexOf('<select') < html.indexOf('>Home</a>'))
    assert.match(html, /href="\/characters\/hero" class="nav-link viewing-identity-label">Hero<\/a>/)
    assert.match(html, /<\/a><div class="viewing-identity-dropdown"><select/)
    assert.match(html, /aria-label="Browsing as"/)
    assert.match(html, /value="ally">Ally<\/option>/)
    assert.doesNotMatch(html, /Omniscient/)
    const previousReloads = reloads
    shell.handleViewingCharacterChange({ target: { value: 'ally' } })
    assert.equal(auth.viewingCharacterId.value, 'ally')
    assert.equal(storage.get('campaign-notes.wiki.viewing-character.user'), 'ally')
    assert.equal(reloads, previousReloads + 1)
})

test('DMs can switch between omniscient and characters, or see omniscient alone', async () => {
    storage.clear()
    role = 'dm'
    anchoredCharacterIds = []
    await auth.login('user', 'password')
    const multiple = await renderNavigation([{ id: 'hero', name: 'Hero' }])
    assert.match(multiple.html, /<select/)
    assert.match(multiple.html, /<span class="nav-link viewing-identity-label">Omniscient \(DM\)<\/span>/)
    multiple.shell.handleViewingCharacterChange({ target: { value: 'hero' } })
    assert.equal(auth.viewingCharacterId.value, 'hero')
    const asCharacter = await renderNavigation([{ id: 'hero', name: 'Hero' }])
    assert.match(asCharacter.html, /href="\/characters\/hero" class="nav-link viewing-identity-label">Hero<\/a>/)
    multiple.shell.handleViewingCharacterChange({ target: { value: '' } })
    assert.equal(auth.viewingCharacterId.value, null)
    assert.equal(storage.has('campaign-notes.wiki.viewing-character.user'), false)

    const single = await renderNavigation([])
    assert.match(single.html, /class="nav-link viewing-identity-label">Omniscient \(DM\)<\/span>/)
    assert.doesNotMatch(single.html, /<select/)
})
