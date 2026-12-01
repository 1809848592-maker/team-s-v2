import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { parse, compileScript } from '@vue/compiler-sfc'
import { build } from 'esbuild'

const root = fileURLToPath(new URL('../', import.meta.url))
const require = createRequire(import.meta.url)
const directory = await mkdtemp(join(tmpdir(), 'teams-review-consent-'))
try {
  const compiled = await build({
    entryPoints: [join(root, 'src/components/DeliveryReviewStatus.vue')],
    bundle: true, platform: 'node', format: 'esm', write: false,
    plugins: [{ name: 'actual-vue', setup(builder) {
      builder.onResolve({ filter: /^vue$/ }, () => ({ path: require.resolve('vue'), external: true }))
      builder.onLoad({ filter: /\.vue$/ }, async ({ path }) => {
        const { descriptor } = parse(await readFile(path, 'utf8'), { filename: path })
        return { contents: compileScript(descriptor, { id: path, inlineTemplate: true }).content, loader: 'ts', resolveDir: join(path, '..') }
      })
    } }],
  })
  const bundle = join(directory, 'status.mjs')
  await writeFile(bundle, compiled.outputFiles[0].text)
  const Status = (await import(pathToFileURL(bundle).href)).default
  const progress = { status: 'failed', attempt: 3, max_attempts: 3, last_error: 'execution_error', message: '审核未完成。', next_attempt_at: null }
  const render = (consentMissing, changes = {}) => renderToString(createSSRApp({
    render: () => h(Status, { status: 'ai_review_partial_failure', consentMissing, progress: { ...progress, ...changes } }),
  }))
  const missing = await render(true)
  assert.match(missing, /项目当前尚未确认数据外发/)
  assert.match(missing, /本次历史失败的具体原因未记录/)
  assert.doesNotMatch(await render(false), /本次历史失败的具体原因未记录/)
  assert.doesNotMatch(await render(null), /本次历史失败的具体原因未记录/)
  assert.doesNotMatch(await render(true, { last_error: 'consent_required' }), /本次历史失败的具体原因未记录/)
  console.log('legacy review failure and current consent are displayed separately')
} finally {
  await rm(directory, { recursive: true, force: true })
}
