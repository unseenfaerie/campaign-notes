import { strict as assert } from 'node:assert'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import { createServer } from 'vite'

let server
let EntityListView
const originalLocalStorage = globalThis.localStorage

before(async () => {
    globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} }
    server = await createServer({
        root: fileURLToPath(new URL('..', import.meta.url)),
        cacheDir: 'node_modules/.vite-entity-list-test',
        server: { middlewareMode: true, hmr: false },
        appType: 'custom',
    })
    EntityListView = (await server.ssrLoadModule('/src/views/EntityListView.vue')).default
})

after(async () => {
    globalThis.localStorage = originalLocalStorage
    await server?.close()
})

async function renderList(records, filter = '') {
    let state
    const component = {
        ...EntityListView,
        setup(props, context) {
            state = EntityListView.setup(props, context)
            state.loading.value = false
            state.records.value = records
            state.nameFilter.value = filter
            return state
        },
    }
    const router = createRouter({
        history: createMemoryHistory(),
        routes: [
            { path: '/:entityRoute', component, props: true },
            { path: '/:entityRoute/:id', name: 'entity-detail', component: { render: () => null } },
        ],
    })
    const app = createSSRApp({ render: () => h(RouterView) })
    app.use(router)
    await router.push('/places')
    await router.isReady()
    const html = await renderToString(app)
    return { html, state }
}

test('sorts displayed labels without a leading The token', async () => {
    const records = [
        { id: 'z', name: 'Zebra' },
        { id: 'there', name: 'Thereafter' },
        { id: 'apple', name: 'the Apple' },
        { id: 'b', name: 'Banana' },
        { id: 'alias', alias: 'THE Cherry' },
        { id: 'The Dragon' },
        { id: 'the', name: 'The' },
    ]
    const { html, state } = await renderList(records)
    assert.deepEqual(state.sortedRecords.value.map((record) => record.id), [
        'apple', 'b', 'alias', 'The Dragon', 'the', 'there', 'z',
    ])
    assert.match(html, />the Apple<\/a>/)
    assert.match(html, />THE Cherry<\/a>/)
    assert.deepEqual(state.records.value, records)
})

test('continues filtering by the original displayed label', async () => {
    const { state } = await renderList([
        { id: 'apple', name: 'The Apple' },
        { id: 'banana', name: 'Banana' },
    ], 'the')
    assert.deepEqual(state.sortedRecords.value.map((record) => record.id), ['apple'])
})
