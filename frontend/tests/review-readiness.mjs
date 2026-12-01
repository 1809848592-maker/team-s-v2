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
const root = fileURLToPath(new URL('../', import.meta.url)), require = createRequire(import.meta.url)
const directory = await mkdtemp(join(tmpdir(), 'teams-readiness-'))
try {
  const compiled = await build({entryPoints:[join(root,'src/components/ReviewReadiness.vue')],bundle:true,platform:'node',format:'esm',write:false,plugins:[{name:'vue',setup(builder){
    builder.onResolve({filter:/^vue$/},()=>({path:require.resolve('vue'),external:true}))
    builder.onLoad({filter:/\.vue$/},async({path})=>{const {descriptor}=parse(await readFile(path,'utf8'),{filename:path});return {contents:compileScript(descriptor,{id:path,inlineTemplate:true}).content,loader:'ts',resolveDir:join(path,'..')}})
  }}]})
  const bundle=join(directory,'readiness.mjs');await writeFile(bundle,compiled.outputFiles[0].text)
  const Component=(await import(pathToFileURL(bundle).href)).default
  const render=disclosure=>renderToString(createSSRApp({render:()=>h(Component,{disclosure})}))
  const unknown=await render(null)
  assert.match(unknown,/状态尚未读取/);assert.doesNotMatch(unknown,/负责人已确认/)
  assert.match(unknown,/DOCX、PPTX、PDF 和 Markdown/)
  assert.match(unknown,/扫描版 PDF 的图片文字不会自动识别/)
  assert.match(unknown,/图片、图表和公式可能未覆盖/)
  assert.match(unknown,/实际提取结果以审核报告为准/)
  assert.match(unknown,/程序格式检查适用于 DOCX 和 PPTX/)
  const member=await render({project_consent:null,can_consent:false})
  assert.match(member,/请联系项目负责人/);assert.match(member,/手动重试/)
  const leader=await render({project_consent:null,can_consent:true})
  assert.match(leader,/决定是否确认/)
  const confirmed=await render({project_consent:{accepted_at:'2026-11-01'},can_consent:false})
  assert.match(confirmed,/负责人已确认/);assert.match(confirmed,/不代表审核服务可用/)
  console.log('review readiness: unknown, member, leader and consent states passed')
} finally { await rm(directory,{recursive:true,force:true}) }
