import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createRenderer, nextTick } from 'vue'
import { parse, compileScript } from '@vue/compiler-sfc'
import { build } from 'esbuild'

const root = new URL('../', import.meta.url).pathname
const require = createRequire(import.meta.url)
const directory = await mkdtemp(join(tmpdir(), 'teams-setup-guide-'))
const originals = { fetch: globalThis.fetch, window: globalThis.window }
let mode = 'empty', calls = [], app, emitted = []
globalThis.window = { dispatchEvent() {} }
globalThis.fetch = async url => {
  const path = String(url); calls.push(path)
  let data = []
  if (mode === 'failure' && path.endsWith('/spec/versions')) return { ok: false, status: 503, json: async () => ({ detail: '固定失败' }) }
  if (mode === 'complete') {
    if (path.endsWith('/plan/versions') || path.endsWith('/spec/versions')) data = [{ id: 'v1' }]
    if (path.endsWith('/agents')) data = [{ id: 'a1', revoked_at: null }]
  }
  return { ok: true, status: 200, json: async () => data }
}
const node = (type, text = '') => ({ type, text, children: [], props: {}, parent: null })
const renderer = createRenderer({
  createElement: type => node(type), createText: text => node('#text', text), createComment: text => node('#comment', text),
  setText: (n, text) => { n.text = text }, setElementText: (n, text) => { n.text = text; n.children = [] },
  patchProp: (n, key, _old, value) => { n.props[key] = value }, parentNode: n => n.parent,
  nextSibling: n => n.parent?.children[n.parent.children.indexOf(n) + 1] ?? null,
  insert: (n, parent, anchor) => { if (n.parent) { const i = n.parent.children.indexOf(n); if (i >= 0) n.parent.children.splice(i, 1) }; const i = anchor ? parent.children.indexOf(anchor) : -1; parent.children.splice(i < 0 ? parent.children.length : i, 0, n); n.parent = parent },
  remove: n => { if (n.parent) n.parent.children.splice(n.parent.children.indexOf(n), 1); n.parent = null },
})
const container = node('root')
const all = n => [n, ...n.children.flatMap(all)]
const text = n => n.text + n.children.map(text).join('')
const steps = () => all(container).filter(n => n.type === 'li')
const button = label => all(container).find(n => n.type === 'button' && text(n).includes(label))
const settle = async () => { for (let i = 0; i < 8; i++) { await new Promise(resolve => setImmediate(resolve)); await nextTick() } }
try {
  const compiled = await build({ entryPoints: [join(root, 'src/components/ProjectSetupGuide.vue')], bundle: true, platform: 'node', format: 'esm', write: false, plugins: [{ name: 'actual-vue', setup(builder) {
    builder.onResolve({ filter: /^vue$/ }, () => ({ path: require.resolve('vue'), external: true }))
    builder.onLoad({ filter: /\.vue$/ }, async ({ path }) => { const { descriptor } = parse(await readFile(path, 'utf8'), { filename: path }); return { contents: compileScript(descriptor, { id: path, inlineTemplate: true }).content, loader: 'ts', resolveDir: join(path, '..') } })
  } }] })
  const bundle = join(directory, 'guide.mjs'); await writeFile(bundle, compiled.outputFiles[0].text)
  const Guide = (await import(pathToFileURL(bundle).href)).default
  const mount = async (overrides = {}) => {
    app = renderer.createApp(Guide, { projectId: 'p1', members: [{ user_id: 'u1' }], deliveries: [], loading: false, onNavigate: tab => emitted.push(tab), onOpenMembers: () => emitted.push('members'), ...overrides })
    app.mount(container); await settle()
  }
  const unmount = () => { app.unmount(); app = undefined; assert.equal(container.children.length, 0) }
  await mount()
  assert.equal(steps().length, 5)
  assert.deepEqual(steps().map(item => ['暂无其他成员','未发布','未发布','无有效智能体','未提交'].some(label => text(item).includes(label))), [true,true,true,true,true])
  assert.equal(calls.length, 3)
  button('成员与邀请').props.onClick(); button('制定方案').props.onClick(); button('设置规范').props.onClick(); button('我的智能体').props.onClick(); button('任务与交付').props.onClick()
  assert.deepEqual(emitted, ['members', 'plan', 'spec', 'agents', 'tasks'])
  unmount()

  mode = 'complete'; calls = []; emitted = []
  await mount({ members: [{ user_id: 'u1' }, { user_id: 'u2' }], deliveries: [{ id: 'd1' }] })
  assert.ok(steps().every(item => text(item).includes('已完成')))
  unmount()

  mode = 'failure'; calls = []
  await mount({ projectError: '读取项目失败' })
  assert.match(text(steps()[0]), /无法读取/)
  assert.match(text(steps()[2]), /无法读取/)
  assert.match(text(steps()[4]), /无法读取/)
  assert.doesNotMatch(text(steps()[2]), /未发布/)
  assert.ok(button('重新读取状态'))
  mode = 'complete'; button('重新读取状态').props.onClick(); await settle()
  assert.match(text(steps()[2]), /已完成/)
  assert.equal(calls.length, 6)
  unmount()

  mode = 'empty'
  await mount({ loading: true })
  assert.match(text(steps()[0]), /正在读取/)
  assert.match(text(steps()[4]), /正在读取/)
  unmount()
} finally {
  app?.unmount()
  globalThis.fetch = originals.fetch; globalThis.window = originals.window
  await rm(directory, { recursive: true, force: true })
}
console.log('4 project setup guide UI cases passed (actual Vue, fixed responses, no network)')
