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
const originals = Object.fromEntries(['fetch','document','window','navigator','Document','ShadowRoot'].map(key => [key,globalThis[key]]))
const listeners = new Map(), waiters = []
let hold = false, copied = '', clipboardFail = false
const projects = ['p1','p2'].map(id => ({id,name:`项目${id}`,role:'leader',created_by:'u1',created_at:'2026-11-01T00:00:00Z'}))
const moduleFor = id => ({id:`m-${id}`,name:`任务${id}`,assignee_ids:['u1'],deadline:null,goal:'完成研究',delivery_format:'md',upstream:[]})
const ok = value => ({ok:true,status:200,json:async()=>value})
globalThis.document = {visibilityState:'visible',addEventListener(name,fn){if(!listeners.has(name)) listeners.set(name,new Set());listeners.get(name).add(fn)},removeEventListener(name,fn){listeners.get(name)?.delete(fn)}}
globalThis.window = {location:{search:'',origin:'http://127.0.0.1:8000',href:'http://127.0.0.1:8000/'},history:{replaceState(){}},dispatchEvent(){},scrollTo(){}}
Object.defineProperty(globalThis, 'navigator', {configurable:true,writable:true,value:{clipboard:{writeText:async value=>{if(clipboardFail)throw Error('denied');copied=value}}}})
globalThis.Document = class {}; globalThis.ShadowRoot = class {}
globalThis.fetch = async (url) => {
  const path=String(url)
  if(path.endsWith('/invitations')) return ok({join_path:'/?invite=secret_test_code'})
  if(path==='/api/projects') return ok(projects)
  if(path==='/api/model-disclosure') return ok({version:'v1',provider:'test',summary:'',terms_url:'',privacy_url:'',uncertainty:'',consent_required:true})
  if(path.includes('/p2/members') && hold) return new Promise(resolve=>waiters.push(()=>resolve(ok([{user_id:'u1',username:'研究者',role:'leader'}]))))
  if(path.endsWith('/members')) return ok([{user_id:'u1',username:'研究者',role:'leader'}])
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
 findButton('项目看板').props.onClick();await settle()
 findButton('成员与邀请').props.onClick();await settle()
 const form = all(container).find(node=>node.type==='form' && all(node).some(child=>child.type==='button' && text(child).includes('生成一次性邀请')))
 assert.ok(form)
 form.props.onSubmit({preventDefault(){},stopPropagation(){}});await settle()
 assert.match(text(container),/这是本机地址/)
 assert.equal(all(container).find(node=>node.props.id==='invite-link').props.value,'http://127.0.0.1:8000/?invite=secret_test_code')
 assert.equal(all(container).find(node=>node.props.id==='invite-code').props.value,'secret_test_code')
 findButton('复制邀请码').props.onClick();await settle();assert.equal(copied,'secret_test_code')
 assert.match(text(container),/已复制/)
 clipboardFail=true;findButton('复制邀请链接').props.onClick();await settle();assert.match(text(container),/手动复制/)
 findButton('刷新').props.onClick();await settle()
 assert.ok(all(container).find(node=>node.props.id==='invite-code'),'same project refresh preserves invite')
 const projectSelect=all(container).find(node=>node.props.id==='project-select')
 projectSelect.props['onUpdate:modelValue']('p2');projectSelect.props.onChange();await settle()
 assert.ok(!all(container).some(node=>node.props.id==='invite-code'),'switching project clears sensitive link')
 app.unmount()
 console.log('invitation sharing, clipboard failure, refresh and project isolation passed')
} finally {
 for(const [key,value] of Object.entries(originals)) {if(value===undefined)delete globalThis[key];else globalThis[key]=value}
 await rm(directory,{recursive:true,force:true})
}
