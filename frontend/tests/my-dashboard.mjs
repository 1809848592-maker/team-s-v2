import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRenderer, nextTick } from 'vue'
import { parse, compileScript } from '@vue/compiler-sfc'
import { build } from 'esbuild'

const root = fileURLToPath(new URL('../', import.meta.url)), require = createRequire(import.meta.url)
const dir = await mkdtemp(join(tmpdir(), 'teams-dashboard-'))
const originalFetch = globalThis.fetch, originalWindow = globalThis.window
const project = id => ({id, name:`项目${id}`, role:'member', created_by:'u1', created_at:'2026-11-01T00:00:00Z'})
const projects = [project('p1'), project('p2')]
let failed = false, membersMode = 'single', submitter = 'u1', largeFixture = false, reviewFixture = false, disclosureMode = 'missing'
const ok = (data, status=200) => ({ok: status === 200, status, json:async()=>data})
globalThis.window = {dispatchEvent(){}}
globalThis.fetch = async url => {
  const path=String(url), id=path.split('/')[3]
  if (membersMode==='failed' && path.endsWith('/members')) return ok({detail:'不可用'}, 503)
  if(path.endsWith('/members')) return ok(membersMode==='multiple' ? [{user_id:'u1',role:'leader'},{user_id:'u2',role:'leader'}] : [{user_id:'u1',role:'leader'}])
  if (failed && id==='p2' && path.endsWith('/drafts')) return ok({detail:'不可用'}, 503)
  if(path.endsWith('/model-disclosure')) return disclosureMode === 'error' ? ok({}, 503) : ok({project_consent: disclosureMode === 'missing' ? null : {accepted_at:'2026-01-01'}})
  if(path.endsWith('/modules') && reviewFixture) return ok([{id:'m-p1',name:'逾期任务',assignee_ids:['u1'],deadline:new Date(Date.now()-86400000).toISOString()}, {id:'m-done',name:'已提交任务',assignee_ids:['u1'],deadline:new Date(Date.now()-86400000).toISOString()}, {id:'m-soon',name:'即将截止任务',assignee_ids:['u1'],deadline:new Date(Date.now()+86400000).toISOString()}, {id:'m-unknown',name:'缺少进度任务',assignee_ids:['u1'],deadline:new Date(Date.now()-86400000).toISOString()}])
  if(path.endsWith('/modules')) return ok(largeFixture ? Array.from({length:10}, (_,i)=>({id:`many-module-${i+1}`,name:`任务编号-${i+1}-结束`,assignee_ids:['u1'],deadline:null})) : [{id:`m-${id}`,name:`任务${id}`,assignee_ids:['u1'],deadline:null}])
  if(path.endsWith('/progress') && reviewFixture) return ok([{module_id:'m-p1',stage:'writing'},{module_id:'m-done',stage:'submitted'},{module_id:'m-soon',stage:'writing'}])
  if(path.endsWith('/progress')) return ok([{module_id:`m-${id}`,stage:'writing'}])
  if(path.endsWith('/deliveries') && reviewFixture) return ok([{id:'failed',module_id:'m-p1',version:2,review_status:'ai_review_partial_failure',review_progress:{status:'failed',last_error:'execution_error'},submitted_by:submitter,filename:'异常稿.md'},{id:'previous',module_id:'m-p1',version:1,review_status:'ai_review_partial_failure',review_progress:{status:'failed'},submitted_by:'u1',filename:'旧异常稿.md'}])
  if(path.endsWith('/deliveries') && largeFixture) return ok([])
  if(path.endsWith('/deliveries')) return ok(id==='p1' ? [{id:'old',module_id:'m-p1',version:1,review_status:'returned',submitted_by:'u1',filename:'旧稿.md'},{id:'new',module_id:'m-p1',version:2,review_status:'pending_final_review',submitted_by:submitter,filename:'新稿.md'}] : [{id:'returned',module_id:'m-p2',version:1,review_status:'returned',submitted_by:'u1',filename:'退回稿.md'}])
  if(path.endsWith('/drafts') && largeFixture) return ok(Array.from({length:10}, (_,i)=>({id:`many-draft-${i+1}`,owner_id:'u1',status:'pending_confirmation',module_id:`many-module-${i+1}`,filename:`稿件编号-${i+1}-结束.md`})))
  if(path.endsWith('/drafts')) return ok(id==='p1' ? [{id:'d1',owner_id:'u1',status:'pending_confirmation',module_id:'m-p1',filename:'草稿.md'}] : [])
  if(path.endsWith('/requests')) return ok(id==='p2' ? [{id:'r2',title:'核对证据',status:'accepted',accepted_by:'u1'}] : [])
  if(path.includes('/events?')) return ok([{id:1,event_type:'plan_published',occurred_at:'2026-11-01T00:00:00Z'}])
  throw Error(`unexpected ${path}`)
}
const makeNode = (type,text='') => ({type,text,children:[],props:{},parent:null,listeners:new Map(),scrollIntoView(){},querySelector(selector){return selector==='input' ? this.children.flatMap(n=>[n,...n.children]).find(n=>n.type==='input') : null},focus(){this.focused=true},addEventListener(name,fn){this.listeners.set(name,fn)},removeEventListener(name){this.listeners.delete(name)}})
const renderer=createRenderer({createElement:type=>makeNode(type),createText:text=>makeNode('#text',text),createComment:text=>makeNode('#comment',text),setText:(n,t)=>{n.text=t},setElementText:(n,t)=>{n.text=t;n.children=[]},patchProp:(n,k,_o,v)=>{n.props[k]=v;if(k==='value')n.value=v},parentNode:n=>n.parent,nextSibling:n=>n.parent?.children[n.parent.children.indexOf(n)+1]??null,insert:(n,p,a)=>{if(n.parent){let i=n.parent.children.indexOf(n);if(i>=0)n.parent.children.splice(i,1)}let i=a?p.children.indexOf(a):-1;p.children.splice(i<0?p.children.length:i,0,n);n.parent=p},remove:n=>{if(n.parent)n.parent.children.splice(n.parent.children.indexOf(n),1);n.parent=null}})
const all=n=>[n,...n.children.flatMap(all)], text=n=>n.text+n.children.map(text).join('')
const settle=async()=>{for(let i=0;i<12;i++){await new Promise(resolve=>setImmediate(resolve));await nextTick()}}
try {
  const built=await build({entryPoints:[join(root,'src/components/MyDashboard.vue')],bundle:true,platform:'node',format:'esm',write:false,plugins:[{name:'vue',setup(b){b.onResolve({filter:/^vue$/},()=>({path:require.resolve('vue'),external:true}));b.onLoad({filter:/\.vue$/},async({path})=>({contents:compileScript(parse(await readFile(path,'utf8'),{filename:path}).descriptor,{id:path,inlineTemplate:true}).content,loader:'ts',resolveDir:join(path,'..')}))}}]})
  const path=join(dir,'component.mjs');await writeFile(path,built.outputFiles[0].text)
  const Component=(await import(pathToFileURL(path).href)).default
  const events=[], container=makeNode('root')
  let app=renderer.createApp(Component,{account:{id:'u1',username:'研究者',is_admin:false},projects:[],onCreateProject:()=>events.push(['create']),onJoinProject:value=>events.push(['join',value])})
  app.mount(container);await settle();assert.match(text(container),/项目准备/);assert.match(text(container),/可以按需完成以下步骤/);assert.match(text(container),/邀请成员，安排分工/);assert.match(text(container),/设置规范，提交成果/);all(container).find(n=>n.type==='button' && text(n)==='使用邀请加入').props.onClick();assert.equal(all(container).find(n=>n.type==='details').open,true);all(container).find(n=>n.type==='button' && text(n)==='创建项目').props.onClick();assert.deepEqual(events.pop(),['create']);const input=all(container).find(n=>n.type==='input');input.value='  invite-code  ';input.listeners.get('input')({target:input});await nextTick();all(container).find(n=>n.type==='form').props.onSubmit({preventDefault(){},stopPropagation(){}});assert.deepEqual(events.pop(),['join','invite-code']);app.unmount()
  app=renderer.createApp(Component,{account:{id:'u1',username:'研究者',is_admin:false},projects,onOpenProject:(...args)=>events.push(args),onSelectProject:id=>events.push(['select',id])})
  app.mount(container);await settle();assert.match(text(container),/任务p1/);assert.match(text(container),/任务p2/);assert.match(text(container),/草稿.md/);assert.match(text(container),/核对证据/);assert.match(text(container),/退回稿.md/);assert.doesNotMatch(text(container),/旧稿.md/);assert.match(text(container),/发布了方案/)
  all(container).find(n=>n.type==='button' && text(n).includes('核对证据')).props.onClick();assert.deepEqual(events.pop(),['p2','requests','r2'])
  all(container).find(n=>n.type==='button' && text(n).includes('任务p1')).props.onClick();assert.deepEqual(events.pop(),['p1','tasks','m-p1'])
  all(container).find(n=>n.type==='button' && text(n).includes('项目p2') && text(n).includes('项目成员')).props.onClick();assert.deepEqual(events.pop(),['select','p2']);app.unmount()
  app=renderer.createApp(Component,{account:{id:'u1',username:'负责人',is_admin:false},projects:[{...project('p1'),role:'leader'}],onOpenProject:(...args)=>events.push(args)});app.mount(container);await settle();assert.match(text(container),/终审交付.*新稿.md/);assert.doesNotMatch(text(container),/旧稿.md/);all(container).find(n=>n.type==='button' && text(n).includes('终审交付')).props.onClick();assert.deepEqual(events.pop(),['p1','tasks','m-p1']);app.unmount()
  membersMode='multiple';app=renderer.createApp(Component,{account:{id:'u1',username:'负责人',is_admin:false},projects:[{...project('p1'),role:'leader'}]});app.mount(container);await settle();assert.doesNotMatch(text(container),/终审交付/);app.unmount()
  submitter='u2';app=renderer.createApp(Component,{account:{id:'u1',username:'负责人',is_admin:false},projects:[{...project('p1'),role:'leader'}]});app.mount(container);await settle();assert.match(text(container),/终审交付.*新稿.md/);app.unmount()
  membersMode='failed';app=renderer.createApp(Component,{account:{id:'u1',username:'负责人',is_admin:false},projects:[{...project('p1'),role:'leader'}]});app.mount(container);await settle();assert.doesNotMatch(text(container),/终审交付/);assert.match(text(container),/部分项目加载失败/);app.unmount()
  membersMode='single';submitter='u1';failed=true;app=renderer.createApp(Component,{account:{id:'u1',username:'研究者',is_admin:false},projects});app.mount(container);await settle();assert.match(text(container),/部分项目加载失败/);assert.match(text(container),/任务p1/);assert.match(text(container),/核对证据/);app.unmount()
  failed=false;largeFixture=true;app=renderer.createApp(Component,{account:{id:'u1',username:'研究者',is_admin:false},projects:[project('p1')]});app.mount(container);await settle()
  assert.doesNotMatch(text(container),/稿件编号-9-结束/);assert.doesNotMatch(text(container),/任务编号-9-结束/)
  all(container).find(n=>n.type==='button' && text(n)==='查看全部 10 条待办').props.onClick();await nextTick();assert.match(text(container),/稿件编号-9-结束/);assert.match(text(container),/稿件编号-10-结束/)
  all(container).find(n=>n.type==='button' && text(n)==='查看全部 10 项任务').props.onClick();await nextTick();assert.match(text(container),/任务编号-9-结束/);assert.match(text(container),/任务编号-10-结束/)
  all(container).find(n=>n.type==='button' && text(n)==='收起待办').props.onClick();all(container).find(n=>n.type==='button' && text(n)==='收起任务').props.onClick();await nextTick();assert.doesNotMatch(text(container),/稿件编号-9-结束/);assert.doesNotMatch(text(container),/任务编号-9-结束/);app.unmount()
  largeFixture=false;reviewFixture=true;submitter='u1';disclosureMode='missing'
  app=renderer.createApp(Component,{account:{id:'u1',username:'负责人',is_admin:false},projects:[{...project('p1'),role:'leader'}],onOpenProject:(...args)=>events.push(args)});app.mount(container);await settle()
  assert.match(text(container),/待负责人确认数据外发/);assert.match(text(container),/查看未完成的审核.*异常稿.md/);assert.doesNotMatch(text(container),/旧异常稿.md/)
  all(container).find(n=>n.type==='button' && text(n).includes('查看未完成的审核')).props.onClick();assert.deepEqual(events.pop(),['p1','tasks','m-p1'])
  const group = name => all(container).find(n=>n.type==='section' && n.props.class==='task-group' && text(n).startsWith(name))
  assert.match(text(group('已逾期')),/逾期任务/);assert.doesNotMatch(text(group('已逾期')),/已提交任务/);assert.match(text(group('已提交')),/已提交任务/);assert.match(text(group('7 天内截止')),/即将截止任务/);assert.match(text(group('状态待确认')),/缺少进度任务/);assert.doesNotMatch(text(group('已逾期')),/缺少进度任务/);app.unmount()
  disclosureMode='accepted';app=renderer.createApp(Component,{account:{id:'u1',username:'负责人',is_admin:false},projects:[{...project('p1'),role:'leader'}]});app.mount(container);await settle();assert.match(text(container),/查看原因并处理/);assert.doesNotMatch(text(container),/待负责人确认数据外发/);app.unmount()
  disclosureMode='error';app=renderer.createApp(Component,{account:{id:'u1',username:'负责人',is_admin:false},projects:[{...project('p1'),role:'leader'}]});app.mount(container);await settle();assert.match(text(container),/部分项目加载失败/);assert.doesNotMatch(text(container),/待负责人确认数据外发/);app.unmount()
  console.log('12 dashboard UI cases passed (empty, cross-project tasks, navigation, review permissions, partial failure)')
} finally {globalThis.fetch=originalFetch;globalThis.window=originalWindow;await rm(dir,{recursive:true,force:true})}
