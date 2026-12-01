import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createRenderer, nextTick } from 'vue'
import { parse, compileScript } from '@vue/compiler-sfc'
import { build } from 'esbuild'

const root = new URL('../', import.meta.url).pathname, require = createRequire(import.meta.url)
const directory = await mkdtemp(join(tmpdir(), 'teams-plan-starter-'))
const original = Object.fromEntries(['fetch', 'document', 'Document', 'ShadowRoot'].map(k => [k, globalThis[k]]))
let calls = []
globalThis.document = {}; globalThis.Document = class {}; globalThis.ShadowRoot = class {}
globalThis.fetch = async (path, options = {}) => {
  calls.push({path:String(path), method:options.method ?? 'GET'})
  const data = String(path).endsWith('/plan/versions') ? [] : {notice:{version:'v1',provider:'test',summary:'',uncertainty:'',terms_url:'',privacy_url:'',consent_required:true},project_consent:null,can_consent:true}
  return {ok:true,status:200,json:async()=>data}
}
const node = (type, text = '') => ({type,text,children:[],props:{},parent:null,addEventListener(){},removeEventListener(){},getRootNode(){return {}},get options(){return this.children.filter(c => c.type === 'option')}})
const renderer = createRenderer({createElement: t => node(t),createText:t=>node('#text',t),createComment:t=>node('#comment',t),setText:(n,t)=>{n.text=t},setElementText:(n,t)=>{n.text=t;n.children=[]},patchProp:(n,k,_o,v)=>{n.props[k]=v;if(k==='value'||k==='multiple')n[k]=v},parentNode:n=>n.parent,nextSibling:n=>n.parent?.children[n.parent.children.indexOf(n)+1]??null,insert:(n,p,a)=>{if(n.parent){const i=n.parent.children.indexOf(n);if(i>=0)n.parent.children.splice(i,1)}const i=a?p.children.indexOf(a):-1;p.children.splice(i<0?p.children.length:i,0,n);n.parent=p},remove:n=>{if(n.parent)n.parent.children.splice(n.parent.children.indexOf(n),1);n.parent=null}})
const container=node('root'), all=n=>[n,...n.children.flatMap(all)], text=n=>n.text+n.children.map(text).join('')
const button=s=>all(container).find(n=>n.type==='button' && text(n).includes(s))
const settle=async()=>{for(let i=0;i<8;i++){await new Promise(r=>setImmediate(r));await nextTick()}}
let app
try {
 const compiled=await build({entryPoints:[join(root,'src/components/PlanPanel.vue')],bundle:true,platform:'node',format:'esm',write:false,plugins:[{name:'vue',setup(b){b.onResolve({filter:/^vue$/},()=>({path:require.resolve('vue'),external:true}));b.onLoad({filter:/\.vue$/},async({path})=>{const {descriptor}=parse(await readFile(path,'utf8'),{filename:path});return {contents:compileScript(descriptor,{id:path,inlineTemplate:true}).content,loader:'ts',resolveDir:join(path,'..')}})}}]})
 const file=join(directory,'panel.mjs');await writeFile(file,compiled.outputFiles[0].text)
 const Panel=(await import(pathToFileURL(file).href)).default
 app=renderer.createApp(Panel,{projectId:'p',accountId:'u',leader:true,members:[{user_id:'u',username:'成员',role:'leader'}]});app.mount(container);await settle()
 button('创建方案').props.onClick();await settle()
 const question=all(container).find(n=>String(n.props.id??'').endsWith('-question'))
 question.props['onUpdate:modelValue']('我的研究问题'); await settle()
 const start=button('添加常用分工');assert.ok(start);start.props.onClick();await settle()
 const fields = part => all(container).filter(n=>String(n.props.id??'').includes(part))
 assert.equal(question.value,'我的研究问题')
 const names=fields('-name-')
 assert.deepEqual(names.map(n=>n.value),['资料整理','撰写与统稿'])
 assert.ok(fields('-goal-').every(n=>!n.value))
 assert.ok(fields('-owners-').every(n=>!n.value || n.value.length===0))
 assert.notEqual(names[0].props.id,names[1].props.id)
 assert.equal(button('添加常用分工'),undefined)
 start.props.onClick();await settle();assert.equal(fields('-name-').length,2)
 assert.ok(calls.every(call=>call.method==='GET'),'模板不应发起发布或其他写入')
 console.log('plan starter preserves draft, adds editable empty assignments, and never publishes')
} finally {app?.unmount(); for(const [key,value] of Object.entries(original)) {if(value===undefined)delete globalThis[key];else globalThis[key]=value} await rm(directory,{recursive:true,force:true})}
