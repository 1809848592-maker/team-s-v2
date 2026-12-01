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
const cases = ['failure','unknown','returned','adopted','reviewing','paused','null-progress'].map(id => ({...moduleFor(id), id, name:id}))
const makeDelivery = (id, status, progress, version=1) => ({id:`d-${id}-${version}`,module_id:id,version,filename:id,review_status:status,review_progress:progress ? {status:progress,attempt:1,max_attempts:3,message:'',next_attempt_at:null} : null,version_binding:null})
const delivered = [makeDelivery('failure','ai_review_partial_failure','failed'),makeDelivery('unknown',null,null),makeDelivery('returned','final_returned',null),makeDelivery('adopted','ai_review_partial_failure','failed'),makeDelivery('adopted','adopted',null,2),makeDelivery('reviewing','ai_reviewing','running'),makeDelivery('paused','ai_reviewing','paused'),makeDelivery('null-progress','ai_reviewing',null)]
const sampleRequests = ['r1','r2'].map(id => ({id,title:`需求${id}`,status:'accepted',accepted_by:'u1',created_by:'u1',target_user_id:'u1',created_at:'2026-11-01T00:00:00Z',messages:[]}))
const ok = value => ({ok:true,status:200,json:async()=>value})
globalThis.document = {visibilityState:'visible',addEventListener(name,fn){if(!listeners.has(name)) listeners.set(name,new Set());listeners.get(name).add(fn)},removeEventListener(name,fn){listeners.get(name)?.delete(fn)}}
let confirmResult = false, confirmCalls = 0
globalThis.window = {confirm(){confirmCalls++; return confirmResult},location:{search:'?project=p1',origin:'http://test.invalid',href:'http://test.invalid/'},history:{replaceState(){}},dispatchEvent(){},scrollTo(){}}
globalThis.Document = class {}; globalThis.ShadowRoot = class {}
globalThis.fetch = async (url) => {
  const path=String(url)
  if(path==='/api/projects') return ok(projects)
  if(path==='/api/model-disclosure') return ok({version:'v1',provider:'test',summary:'',terms_url:'',privacy_url:'',uncertainty:'',consent_required:true})
  if(path.includes('/p2/members') && hold) return new Promise(resolve=>waiters.push(()=>resolve(ok([{user_id:'u1',username:'研究者',role:'member'}]))))
  if(path.startsWith('/api/notifications?')) return ok([{id:'n1',kind:'request_created',details:{request_id:'r1'},message:'请求一',read_at:null},{id:'n2',kind:'request_responded',details:{request_id:'r2'},message:'请求二',read_at:null},{id:'n3',kind:'delivery_resubmission_requested',details:{module_id:'failure',request_id:'not-a-request'},message:'重新提交',read_at:null},{id:'n4',kind:'request_created',details:{},message:'缺少目标',read_at:null}])
  if(path.endsWith('/requests')) return ok(sampleRequests)
  if(path.includes('/requests/')) return ok(sampleRequests.find(item => path.endsWith('/'+item.id)))
  if(path.endsWith('/members')) return ok([{user_id:'u1',username:'研究者',role:'member'}])
  if(path.endsWith('/model-disclosure')) return ok({notice:{version:'v1',provider:'test',summary:'',terms_url:'',privacy_url:'',uncertainty:'',consent_required:true},project_consent:null,submission_acknowledged:false,can_consent:true})
  if(path.endsWith('/modules')) return ok(cases)
  if(path.endsWith('/deliveries')) return ok(delivered)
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
 const metric = label => {
   const item = all(container).find(node => node.type === 'button' && text(node).startsWith(label))
   assert.ok(item, `missing ${label}`)
   return text(item)
 }
 assert.match(metric('审核未完成'), /审核未完成2/)
 assert.match(metric('状态待确认'), /状态待确认2/)
 assert.match(metric('已退回'), /已退回1/)
 assert.match(metric('审核中'), /审核中1/)
 assert.match(metric('已采用'), /已采用1/)
 assert.match(text(container), /具体检查是否覆盖，请进入交付审核报告查看/)
 assert.match(text(container), /后台审核进度未读取/)
 assert.match(text(container), /审核状态未读取/)
 assert.match(text(container), /终审退回/)
 for (const [label, expected] of [['审核未完成',['failure','paused']], ['状态待确认',['unknown','null-progress']], ['已退回',['returned']], ['已采用',['adopted']], ['审核中',['reviewing']], ['尚未交付',[]]]) {
   findButton(label).props.onClick(); await settle()
   const grid = all(container).find(node => node.type === 'div' && node.props['aria-label'] === '分工模块看板')
   const cards = all(grid).filter(node => node.type === 'article')
   assert.deepEqual(cards.map(card => all(card).find(node => node.type === 'h3')?.text), expected, label)
   assert.ok(findButton('清除筛选'))
 }
 findButton('清除筛选').props.onClick(); await settle()
 assert.equal(all(all(container).find(node => node.type === 'div' && node.props['aria-label'] === '分工模块看板')).filter(node => node.type === 'article').length, cases.length)
 function components(vnode) {
   if (!vnode || typeof vnode !== 'object') return []
   const fromComponent = vnode.component ? [vnode.component, ...components(vnode.component.subTree)] : []
   return [...fromComponent, ...(Array.isArray(vnode.children) ? vnode.children.flatMap(components) : [])]
 }
 const openNote = async message => {
   const toggle = findButton('站内通知'); if (toggle.props['aria-expanded'] !== true) {toggle.props.onClick(); await settle()}
   const row = all(container).find(node => node.type === 'li' && text(node).includes(message))
   const action = all(row).find(node => node.type === 'button' && text(node).startsWith('查看'))
   assert.ok(action, `missing notification link for ${message}`); action.props.onClick(); await settle()
 }
 findButton('站内通知').props.onClick(); await settle()
 const missing = all(container).find(node => node.type === 'li' && text(node).includes('缺少目标'))
 assert.equal(all(missing).filter(node => node.type === 'button' && text(node).startsWith('查看')).length, 0)
 await openNote('请求一')
 assert.equal(findButton('需求r1').props['aria-current'], 'true')
 findButton('需求r2').props.onClick(); await settle()
 assert.equal(findButton('需求r2').props['aria-current'], 'true')
 await openNote('请求一')
 assert.equal(findButton('需求r1').props['aria-current'], 'true')
 const responseInput = all(container).find(node => node.type === 'textarea' && node.props.id === 'request-response')
 assert.ok(responseInput)
 responseInput.value = '待发送的回应'
 responseInput.listeners.get('input')({target: responseInput})
 await nextTick()
 await openNote('请求二')
 assert.equal(findButton('需求r1').props['aria-current'], 'true')
 assert.match(text(container), /当前有尚未发送的内容/)
 // Declining a cross-page jump leaves the response intact.
 await openNote('重新提交')
 assert.equal(confirmCalls, 1)
 assert.equal(responseInput.value, '待发送的回应')
 assert.equal(findButton('需求r1').props['aria-current'], 'true')
 findButton('放弃输入并切换').props.onClick(); await settle()
 assert.equal(findButton('需求r2').props['aria-current'], 'true')
 confirmCalls = 0
 await openNote('请求一')
 assert.equal(findButton('需求r1').props['aria-current'], 'true')
 // Cross-page navigation must stop for a busy editor, and ask before discarding a draft.
 const requestInstance = components(app._instance.subTree).find(instance => instance.type.__name === 'RequestPanel')
 const originalNavigationState = requestInstance.exposed.navigationState
 requestInstance.exposed.navigationState = () => ({busy:true,dirty:true})
 await openNote('重新提交')
 assert.ok(components(app._instance.subTree).some(instance => instance.type.__name === 'RequestPanel'))
 assert.match(text(container), /当前操作尚未完成/)
 assert.equal(confirmCalls, 0)
 requestInstance.exposed.navigationState = () => ({busy:false,dirty:true})
 await openNote('重新提交')
 assert.ok(components(app._instance.subTree).some(instance => instance.type.__name === 'RequestPanel'))
 assert.equal(confirmCalls, 1)
 confirmResult = true
 await openNote('重新提交')
 assert.equal(confirmCalls, 2)
 assert.equal(components(app._instance.subTree).find(instance => instance.type.__name === 'TaskPanel').props.initialModuleId, 'failure')
 requestInstance.exposed.navigationState = originalNavigationState
 findButton('项目看板').props.onClick(); await settle()
 const attention = all(container).find(node => node.type === 'section' && node.props['aria-labelledby'] === 'board-review-attention-title')
 const row = all(attention).find(node => node.type === 'li' && text(node).includes('failure'))
 const action = all(row).find(node => node.type === 'button')
 action.props.onClick();await settle()
 const task = components(app._instance.subTree).find(instance => instance.type.__name === 'TaskPanel')
 assert.ok(task)
 assert.equal(task.props.initialModuleId, 'failure')
 app.unmount()
 console.log('review state counts, latest version and navigation passed (actual Vue, fixed responses, no network)')
} finally {
 for(const [key,value] of Object.entries(originals)) {if(value===undefined)delete globalThis[key];else globalThis[key]=value}
 await rm(directory,{recursive:true,force:true})
}
