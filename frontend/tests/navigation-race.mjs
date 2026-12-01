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
const directory = await mkdtemp(join(tmpdir(), 'teams-navigation-'))
const originals = Object.fromEntries(['fetch','document','window','Document','ShadowRoot'].map(key => [key,globalThis[key]]))
const listeners = new Map(), waiters = []
let hold = false
const projects = ['p1','p2'].map(id => ({id,name:`项目${id}`,role:'member',created_by:'u1',created_at:'2026-11-01T00:00:00Z'}))
const moduleFor = id => ({id:`m-${id}`,name:`任务${id}`,assignee_ids:['u1'],deadline:null,goal:'完成研究',delivery_format:'md',upstream:[]})
const ok = value => ({ok:true,status:200,json:async()=>value})
globalThis.document = {visibilityState:'visible',addEventListener(name,fn){if(!listeners.has(name)) listeners.set(name,new Set());listeners.get(name).add(fn)},removeEventListener(name,fn){listeners.get(name)?.delete(fn)}}
globalThis.window = {location:{search:'',origin:'http://test.invalid',href:'http://test.invalid/'},history:{replaceState(){}},dispatchEvent(){},scrollTo(){}}
globalThis.Document = class {}; globalThis.ShadowRoot = class {}
globalThis.fetch = async (url) => {
  const path=String(url)
  if(path==='/api/projects') return ok(projects)
  if(path==='/api/model-disclosure') return ok({version:'v1',provider:'test',summary:'',terms_url:'',privacy_url:'',uncertainty:'',consent_required:true})
  if(path.includes('/p2/members') && hold) return new Promise(resolve=>waiters.push(()=>resolve(ok([{user_id:'u1',username:'研究者',role:'member'}]))))
  if(path.endsWith('/members')) return ok([{user_id:'u1',username:'研究者',role:'member'}])
  if(path.endsWith('/model-disclosure')) return ok({notice:{version:'v1',provider:'test',summary:'',terms_url:'',privacy_url:'',uncertainty:'',consent_required:true},project_consent:null,submission_acknowledged:false,can_consent:true})
  if(path.endsWith('/modules')) return ok(path.includes('/p2/') ? [moduleFor('p2'), moduleFor('other')] : [moduleFor('p1')])
  if(path.endsWith('/drafts') && path.includes('/p2/')) return ok([{id:'draft-p2',module_id:'m-p2',owner_id:'u1',filename:'待确认-p2',status:'pending_confirmation'}])
  if(path.endsWith('/progress')) return ok([])
  if(path.endsWith('/bottlenecks')) return ok({items:[],evaluated_at:'2026-11-01T00:00:00Z'})
  return ok([])
}
const makeNode=(type,text='')=>({type,text,children:[],props:{},parent:null,listeners:new Map(),selectedIndex:-1,addEventListener(name,handler){this.listeners.set(name,handler)},removeEventListener(name){this.listeners.delete(name)},getRootNode(){return{}},get options(){return this.children.flatMap(child=>child.type==='option'?[child]:child.options)}})
const renderer=createRenderer({
 createElement:type=>makeNode(type),createText:text=>makeNode('#text',text),createComment:text=>makeNode('#comment',text),
 setText:(node,text)=>{node.text=text},setElementText:(node,text)=>{node.text=text;node.children=[]},
 patchProp:(node,key,_old,value)=>{node.props[key]=value;if(key==='value'||key==='multiple')node[key]=value},parentNode:node=>node.parent,
 nextSibling:node=>node.parent?.children[node.parent.children.indexOf(node)+1]??null,
 insert:(node,parent,anchor)=>{if(node.parent){const i=node.parent.children.indexOf(node);if(i>=0)node.parent.children.splice(i,1)}const i=anchor?parent.children.indexOf(anchor):-1;parent.children.splice(i<0?parent.children.length:i,0,node);node.parent=parent},
 remove:node=>{if(node.parent)node.parent.children.splice(node.parent.children.indexOf(node),1);node.parent=null},
})
const container=makeNode('root')
const all=node=>[node,...node.children.flatMap(all)], text=node=>node.text+node.children.map(text).join('')
const findButton=label=>all(container).find(node=>node.type==='button' && text(node).includes(label))
const settle=async()=>{for(let i=0;i<10;i++){await new Promise(resolve=>setImmediate(resolve));await nextTick()}}
try {
 const compiled=await build({entryPoints:[join(root,'src/components/ProjectWorkspace.vue')],bundle:true,platform:'node',format:'esm',write:false,plugins:[{name:'actual-vue',setup(builder){
   builder.onResolve({filter:/^vue$/},()=>({path:require.resolve('vue'),external:true}))
   builder.onLoad({filter:/\.vue$/},async({path})=>{const {descriptor}=parse(await readFile(path,'utf8'),{filename:path});return {contents:compileScript(descriptor,{id:path,inlineTemplate:true}).content,loader:'ts',resolveDir:join(path,'..')}})
 }}]})
 const bundle=join(directory,'workspace.mjs');await writeFile(bundle,compiled.outputFiles[0].text)
 const Workspace=(await import(pathToFileURL(bundle).href)).default
 const app=renderer.createApp(Workspace,{account:{id:'u1',username:'研究者',is_admin:false},busy:false});app.mount(container);await settle()
 const home = findButton('我的工作台')
 assert.ok(home)
 const pending = findButton('待确认-p2')
 assert.ok(pending,'dashboard should show the second project draft')
 hold=true
 pending.props.onClick();await settle()
 assert.equal(waiters.length,1,'switch must wait for second project')
 home.props.onClick();await settle()
 hold=false
 waiters.shift()();await settle()
 assert.ok(findButton('待确认-p2'),'a completed old navigation must not override a return home')
 hold=false
 findButton('待确认-p2').props.onClick();await settle()
 function components(vnode) {
   if (!vnode || typeof vnode !== 'object') return []
   const fromComponent = vnode.component ? [vnode.component, ...components(vnode.component.subTree)] : []
   return [...fromComponent, ...(Array.isArray(vnode.children) ? vnode.children.flatMap(components) : [])]
 }
 const task = components(app._instance.subTree).find(instance => instance.type.__name === 'TaskPanel')
 assert.ok(task,'task panel should open')
 assert.equal(task.props.projectId,'p2')
 assert.equal(task.props.initialModuleId,'m-p2','task navigation must open intended module')
 task.props.initialModuleId='m-other';await settle()
 assert.ok(all(container).some(node=>node.type==='h3' && text(node)==='任务other'),'changing target while task panel stays open must select the new task')
 const summary = all(container).find(node => node.props.id === 'progress-summary')
 assert.ok(summary)
 summary.value='尚未保存的进度'
 summary.listeners.get('input')?.({target:summary})
 await nextTick()
 task.props.initialModuleId='m-p2';await settle()
 assert.match(text(container),/放弃当前未提交内容/,'external navigation must preserve unfinished input')
 assert.equal(summary.value,'尚未保存的进度')
 app.unmount()
 console.log('navigation race, target changes and unsaved input cases passed (actual Vue, fixed responses, no network)')
} finally {
 for(const [key,value] of Object.entries(originals)) {if(value===undefined)delete globalThis[key];else globalThis[key]=value}
 await rm(directory,{recursive:true,force:true})
}
