<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { Account } from '../api/auth'
import { ApiError, api, dateText, errorText, platformWorkerName, planSelfCheckEventLabels, projectLinkageEventLabels, projectPath, requestLabels, reviewJobEventLabels, reviewStatusText, stageLabels } from '../api/client'
import type { Project, Member, Module, ModuleProgress, Progress, Delivery, DraftView, CollaborationRequest, Notification, ProjectEvent, ModelDisclosure, Bottleneck } from '../api/types'
import PlanPanel from './PlanPanel.vue'
import SpecPanel from './SpecPanel.vue'
import TaskPanel from './TaskPanel.vue'
import RequestPanel from './RequestPanel.vue'
import EventTimeline from './EventTimeline.vue'
import AgentPanel from './AgentPanel.vue'
import DeliveryReviewStatus from './DeliveryReviewStatus.vue'
import DeliveryVersionBinding from './DeliveryVersionBinding.vue'
import ModelDisclosureNotice from './ModelDisclosureNotice.vue'
import AdminUsagePanel from './AdminUsagePanel.vue'
import ProjectLinkagePanel from './ProjectLinkagePanel.vue'
import MyDashboard from './MyDashboard.vue'
import ProjectSetupGuide from './ProjectSetupGuide.vue'
import DependencyGraph from './DependencyGraph.vue'
import { useReviewPolling } from '../composables/useReviewPolling'
import { useBottlenecks } from '../composables/useBottlenecks'
const props = defineProps<{account:Account;busy:boolean;logoutError?:string}>()
defineEmits<{logout:[]}>()
const projects = ref<Project[]>([]), selected = ref(''), members = ref<Member[]>([]), modules = ref<Module[]>([])
const projectsLoaded = ref(false)
const progress = ref<ModuleProgress[]>([]), deliveries = ref<Delivery[]>([]), requests = ref<CollaborationRequest[]>([]), events = ref<ProjectEvent[]>([]), notifications = ref<Notification[]>([])
const drafts = ref<DraftView[]>([])
const error = ref(''), notice = ref(''), loading = ref(true), acting = ref(false), projectName = ref('')
const createProjectDetails = ref<HTMLDetailsElement | null>(null)
function openCreateProject() {
  if (!createProjectDetails.value) return
  createProjectDetails.value.open = true
  createProjectDetails.value.scrollIntoView({ block: 'nearest' })
  createProjectDetails.value.querySelector<HTMLInputElement>('#new-project-name')?.focus()
}
const inviteRole = ref<'member'|'leader'>('member'), inviteLink = ref(''), showMembers = ref(false), showNotifications = ref(false)
const inviteCopyMessage = ref('')
const inviteCode = computed(() => { try { return new URL(inviteLink.value).searchParams.get('invite') ?? '' } catch { return '' } })
const inviteIsLocal = computed(() => { try { return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(inviteLink.value).hostname) } catch { return false } })
async function copyInvite(value: string) {
  if (!value) return
  const link = inviteLink.value, projectId = selected.value, accountId = props.account.id
  const current = () => mounted && inviteLink.value === link && selected.value === projectId && props.account.id === accountId
  try {
    if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable')
    await navigator.clipboard.writeText(value)
    if (current()) inviteCopyMessage.value = '已复制。请只发给受邀成员。'
  } catch { if (current()) inviteCopyMessage.value = '无法自动复制，请选中上面的内容手动复制。' }
}
const modelDisclosure = ref<ModelDisclosure | null>(null), disclosureError = ref(''), disclosureLoading = ref(false), creationConsent = ref(false)
let disclosureSequence = 0
const inviteToken = ref(new URLSearchParams(window.location.search).get('invite') ?? '')
const tabs = [{key:'board',label:'项目看板'},{key:'plan',label:'方案与分工'},{key:'spec',label:'规范与模板'},{key:'tasks',label:'任务与交付'},{key:'linkage',label:'衔接审核'},{key:'requests',label:'协作需求'},{key:'agents',label:'我的智能体'},{key:'timeline',label:'时间线'}] as const
const tab = ref<string>(new URLSearchParams(window.location.search).has('project') ? 'board' : 'home')
const agentPageVersion = ref(0)
const preferredModule = ref('')
const preferredRequest = ref('')
type BoardFilter = 'all'|'active'|'none'|'reviewing'|'incomplete'|'unknown'|'returned'|'pending'|'adopted'
const boardFilter = ref<BoardFilter>('all')
const boardFilterAnchor = ref<HTMLElement | null>(null)
const filterLabels: Record<BoardFilter,string> = {all:'全部模块',active:'进行中',none:'尚未交付',reviewing:'审核中',incomplete:'审核未完成',unknown:'状态待确认',returned:'已退回',pending:'待终审',adopted:'已采用'}
const filteredModules = computed(() => modules.value.filter(module => {
  if (boardFilter.value === 'all') return true
  if (boardFilter.value === 'active') return ['planning','writing','checking'].includes(stage(module.id)?.stage ?? '')
  return boardReviewState(latestDelivery(module.id)) === boardFilter.value
}))
async function filterBoard(value: BoardFilter) {
  boardFilter.value = value
  await nextTick()
  boardFilterAnchor.value?.scrollIntoView?.({block:'start', behavior:'smooth'})
}
watch(selected, () => { boardFilter.value = 'all'; inviteLink.value = ''; inviteCopyMessage.value = '' })
function notificationTarget(notification: Notification): {page:'tasks'|'requests'|'plan'|'spec'; id?:string; label:string} | null {
  const details = notification.details
  if (notification.kind === 'delivery_resubmission_requested') return typeof details?.module_id === 'string' && details.module_id ? {page:'tasks',id:details.module_id,label:'查看任务'} : null
  if (notification.kind.startsWith('request_')) return typeof details?.request_id === 'string' && details.request_id ? {page:'requests',id:details.request_id,label:'查看需求'} : null
  if (notification.kind === 'plan_updated') return {page:'plan',label:'查看方案'}
  if (notification.kind === 'spec_updated') return {page:'spec',label:'查看规范'}
  return null
}
const taskPanel = ref<{navigationState:()=>{dirty:boolean;busy:boolean}} | null>(null)
const requestPanel = ref<{navigationState:()=>{dirty:boolean;busy:boolean}} | null>(null)
const notificationNavigationMessage = ref('')
let notificationNavigation = 0
async function openNotification(notification: Notification) {
  const target = notificationTarget(notification)
  if (!target) return
  notificationNavigationMessage.value = ''
  if (target.page !== tab.value) {
    const state = tab.value === 'tasks' ? taskPanel.value?.navigationState() : tab.value === 'requests' ? requestPanel.value?.navigationState() : undefined
    if (state?.busy) { notificationNavigationMessage.value = '当前操作尚未完成，请稍后再切换。'; return }
    if (state?.dirty && !window.confirm('当前有尚未保存的内容，切换后会丢失。确定切换吗？')) return
  }
  const navigation = ++notificationNavigation, projectId = selected.value
  preferredModule.value = ''; preferredRequest.value = ''
  await nextTick()
  if (navigation !== notificationNavigation || selected.value !== projectId) return
  if (target.page === 'tasks') preferredModule.value = target.id ?? ''
  if (target.page === 'requests') preferredRequest.value = target.id ?? ''
  tab.value = target.page
  showNotifications.value = false
}
const current = computed(()=>projects.value.find(p=>p.id===selected.value))
const leader = computed(()=>current.value?.role==='leader')
const unread = computed(()=>notifications.value.filter(n=>!n.read_at))
const todo = computed(()=>requests.value.filter(r=>r.status==='responded' ? r.created_by===props.account.id : r.status==='accepted' ? r.accepted_by===props.account.id : r.status==='open' && (r.target_user_id===props.account.id || modules.value.some(m=>m.id===r.target_module_id && m.assignee_ids.includes(props.account.id)))))
const pendingDrafts = computed(()=>drafts.value.filter(draft=>draft.owner_id===props.account.id && draft.status==='pending_confirmation'))
const { data: bottlenecks, error: bottleneckError, refreshing: bottleneckRefreshing, refresh: refreshBottlenecks } = useBottlenecks({
  contextKey: () => `${selected.value}:${props.account.id}`,
  projectId: () => selected.value,
  enabled: () => leader.value && tab.value === 'board' && !loading.value && !acting.value && !error.value,
})
function moduleBottlenecks(moduleId: string) { return bottlenecks.value?.items.filter(item => item.module_id === moduleId) ?? [] }
function bottleneckText(item: Bottleneck) {
  if (item.kind === 'submission_overdue') return '超期未提交'
  if (item.kind === 'request_overdue') return '需求回应超时'
  return `退回超过 ${bottlenecks.value?.return_after_days} 天未重新提交`
}
function openBottleneck(item: Bottleneck) {
  if (item.request_id) { preferredRequest.value = item.request_id; tab.value = 'requests' }
  else if (item.module_id) { preferredModule.value = item.module_id; tab.value = 'tasks' }
}
const { error: reviewError, refreshing: reviewRefreshing, retry: retryReview } = useReviewPolling({
  contextKey: () => `${selected.value}:${props.account.id}`,
  projectId: () => selected.value,
  enabled: () => tab.value === 'board' && !loading.value && !acting.value && !error.value,
  deliveries,
})
let serial = 0
let navigationSerial = 0
let loadedId = ''
let mounted = true
function name(id:string) { return members.value.find(m=>m.user_id===id)?.username ?? id }
function stage(moduleId:string) { return progress.value.find(p=>p.module_id===moduleId) }
function latestDelivery(moduleId:string) { return deliveries.value.filter(item=>item.module_id===moduleId).reduce<Delivery|undefined>((latest,item)=>!latest || item.version>latest.version ? item : latest,undefined) }
function boardReviewState(item: Delivery | undefined): 'none'|'unknown'|'incomplete'|'reviewing'|'returned'|'pending'|'adopted' {
  if (!item) return 'none'
  if (!item.review_status) return 'unknown'
  if (item.review_status === 'returned' || item.review_status === 'final_returned') return 'returned'
  if (item.review_status === 'pending_final_review') return 'pending'
  if (item.review_status === 'adopted') return 'adopted'
  if (item.review_status === 'ai_review_partial_failure' || (item.review_progress && ['failed', 'paused', 'retry_wait'].includes(item.review_progress.status))) return 'incomplete'
  if (!item.review_progress) return 'unknown'
  return 'reviewing'
}
function boardReviewLabel(item: Delivery | undefined): string {
  if (!item?.review_status) return '审核状态未读取'
  if (item.review_progress?.status === 'failed') return '后台审核失败'
  if (item.review_progress?.status === 'paused') return '审核已暂停'
  if (item.review_progress?.status === 'retry_wait') return '等待后台重试'
  if (item.review_status === 'ai_review_partial_failure') return '审核部分失败'
  if (!item.review_progress && item.review_status === 'ai_reviewing') return '后台审核进度未读取'
  return reviewStatusText(item.review_status)
}
function progressSource(item:Progress) { return item.source==='agent' ? `${item.agent_name || '智能体'} 代表 ${name(item.user_id)}` : `${name(item.user_id)} · 本人记录` }
function eventActor(event:ProjectEvent) {
  const platform = platformWorkerName(event)
  if(platform) return platform
  if(event.actor_type==='human') return name(event.actor_id)
  const agent = progress.value.map(item=>item.last_report).find(item=>item?.agent_id===event.actor_id) ?? drafts.value.find(item=>item.agent_id===event.actor_id) ?? requests.value.flatMap(item=>item.messages).find(item=>item.agent_id===event.actor_id)
  const agentName = agent?.agent_name || (typeof event.details.agent_name==='string' && event.details.agent_name) || '智能体'
  return `${agentName} 代表 ${event.represented_user_id ? name(event.represented_user_id) : '所属人'}`
}
const activityLabels: Record<string,string> = {...reviewJobEventLabels,...projectLinkageEventLabels,...planSelfCheckEventLabels,project_created:'创建项目',model_data_transfer_consented:'同意审核数据外发',submission_data_transfer_disclosed:'阅读首次交付外发告知',llm_project_quota_updated:'调整项目审核额度',invitation_created:'创建邀请',member_joined:'加入项目',plan_published:'发布方案',module_updated:'更新分工',spec_published:'发布规范',spec_draft_requested:'请求辅助起草规范',spec_draft_generated:'生成规范条目草稿',template_uploaded:'上传模板',delivery_submitted:'提交交付',delivery_resubmission_requested:'要求重新提交交付',delivery_review_started:'开始交付审核',delivery_review_state_changed:'更新交付审核状态',agent_registered:'登记智能体',agent_revoked:'吊销智能体令牌',agent_draft_uploaded:'上传交付稿',agent_draft_confirmed:'确认交付稿',material_uploaded:'上传共享材料',progress_reported:'回报进度',request_created:'发起需求',request_accepted:'接手需求',request_responded:'回应需求',request_supplemented:'补充需求',request_resolved:'确认解决',notification_read:'阅读通知'}
function goHome() {
  ++navigationSerial
  tab.value = 'home'
  const params = new URLSearchParams(window.location.search)
  params.delete('project')
  const query = params.toString()
  window.history.replaceState(null, '', query ? `/?${query}` : '/')
}
async function openDashboardProject(projectId: string, page = 'board', targetId?: string) {
  if (!projects.value.some(project => project.id === projectId)) return
  const navigation = ++navigationSerial, accountId = props.account.id
  tab.value = 'board'
  if (selected.value !== projectId) {
    selected.value = projectId
    await loadProject()
    if (navigation !== navigationSerial || accountId !== props.account.id || selected.value !== projectId || tab.value !== 'board') return
  } else if (!inviteToken.value) {
    const params = new URLSearchParams(window.location.search)
    params.set('project', projectId)
    window.history.replaceState(null, '', `/?${params}`)
  }
  preferredModule.value = page === 'tasks' ? (targetId ?? '') : ''
  preferredRequest.value = page === 'requests' ? (targetId ?? '') : ''
  tab.value = ['board','plan','spec','tasks','linkage','requests','agents','timeline'].includes(page) ? page : 'board'
}
function changeSelectedProject() {
  ++navigationSerial
  tab.value = 'board'
  void loadProject()
}
function openAdmin() { ++navigationSerial; tab.value = 'admin' }
function joinFromDashboard(value: string) {
  const input = value.trim()
  let token = ''
  try {
    const url = new URL(input, window.location.origin)
    token = url.searchParams.get('invite') ?? ''
  } catch { /* a plain invitation code is handled below */ }
  if (!token && /^[A-Za-z0-9_-]{1,128}$/.test(input)) token = input
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(token)) {
    error.value = '请粘贴完整邀请链接或有效的邀请码。'
    return
  }
  error.value = ''
  inviteToken.value = token
  const params = new URLSearchParams(window.location.search)
  params.set('invite', token)
  window.history.replaceState(null, '', `/?${params}`)
  window.scrollTo({top: 0, behavior: 'auto'})
}
function openMembers() {
  showMembers.value = true
  void nextTick(() => document.getElementById('members-title')?.scrollIntoView({ block: 'start' }))
}
function refreshProject() { ++agentPageVersion.value; void loadProject() }
async function loadProject() {
  const pid = selected.value, accountId = props.account.id, sequence = ++serial
  if(!pid) { loading.value = false; return }
  loading.value = true; error.value = ''
  if (pid !== loadedId) { members.value=[]; modules.value=[]; progress.value=[]; deliveries.value=[]; requests.value=[]; events.value=[]; notifications.value=[]; drafts.value=[]; preferredModule.value=''; preferredRequest.value='' }
  const params = new URLSearchParams(window.location.search)
  if(!inviteToken.value && tab.value !== 'home') {params.set('project',pid); window.history.replaceState(null,'',`/?${params}`)}
  try {
    const base = projectPath(pid)
    const results = await Promise.all([
      api<Member[]>(`${base}/members`), api<Module[]>(`${base}/modules`), api<ModuleProgress[]>(`${base}/progress`),
      api<Delivery[]>(`${base}/deliveries`), api<CollaborationRequest[]>(`${base}/requests`), api<ProjectEvent[]>(`${base}/events?actor_kind=participant&limit=6`), api<Notification[]>(`/api/notifications?project_id=${encodeURIComponent(pid)}`),
      api<DraftView[]>(`${base}/drafts`),
    ])
    if(!mounted || accountId !== props.account.id || pid !== selected.value || sequence !== serial) return
    loadedId = pid
    ;[members.value, modules.value, progress.value, deliveries.value, requests.value, events.value, notifications.value, drafts.value] = results
    drafts.value = drafts.value.filter(item=>item.owner_id===accountId)
  } catch(e) { if(mounted && accountId===props.account.id && pid===selected.value && sequence===serial) error.value = errorText(e) }
  finally { if(mounted && accountId===props.account.id && pid===selected.value && sequence===serial) loading.value = false }
}
async function loadProjects(preferred?:string) {
  ++agentPageVersion.value
  const accountId = props.account.id
  try {
    const nextProjects = await api<Project[]>('/api/projects')
    if(!mounted || accountId !== props.account.id) return
    projects.value = nextProjects
    projectsLoaded.value = true
    const wanted = preferred ?? selected.value ?? ''
    const fromUrl = new URLSearchParams(window.location.search).get('project')
    selected.value = projects.value.find(p=>p.id===wanted)?.id ?? projects.value.find(p=>p.id===fromUrl)?.id ?? projects.value[0]?.id ?? ''
    await loadProject()
  } catch(e) {if(mounted && accountId===props.account.id){error.value=errorText(e);loading.value=false}}
}
async function loadDisclosure() {
  const owner = ++disclosureSequence, accountId = props.account.id
  disclosureLoading.value = true; disclosureError.value = ''
  try { const result = await api<ModelDisclosure>('/api/model-disclosure'); if(mounted && owner === disclosureSequence && accountId === props.account.id) modelDisclosure.value = result }
  catch(cause) { if(mounted && owner === disclosureSequence && accountId === props.account.id) disclosureError.value = errorText(cause) }
  finally { if(mounted && owner === disclosureSequence && accountId === props.account.id) disclosureLoading.value = false }
}
async function createProject() {
  if(acting.value || !modelDisclosure.value || disclosureLoading.value) return
  const accountId = props.account.id
  const currentAccount = () => mounted && accountId === props.account.id
  acting.value=true;error.value='';notice.value=''
  try {
    const project=await api<Project>('/api/projects',{name:projectName.value,data_transfer_consent:creationConsent.value,disclosure_version:modelDisclosure.value.version})
    if(!currentAccount()) return
    projectName.value='';creationConsent.value=false;tab.value='board'
    await loadProjects(project.id)
    if(currentAccount()) notice.value='项目已创建。可以先邀请成员，再发布方案与分工。'
  } catch(cause) {
    if(!currentAccount()) return
    error.value=errorText(cause)
    if(cause instanceof ApiError && cause.status===409) {creationConsent.value=false;await loadDisclosure()}
  } finally {if(currentAccount()) acting.value=false}
}
async function createInvite() {
  if(acting.value) return
  const pid = selected.value, accountId = props.account.id
  const current = () => mounted && selected.value === pid && props.account.id === accountId
  acting.value=true;error.value='';inviteLink.value='';inviteCopyMessage.value=''
  try {const result=await api<{join_path:string}>(`${projectPath(pid)}/invitations`,{role:inviteRole.value});if(current()){inviteLink.value=new URL(result.join_path,window.location.origin).href;notice.value='一次性邀请已生成。请将链接交给受邀成员。'}}
  catch(e){if(current())error.value=errorText(e)}finally{if(mounted && props.account.id===accountId)acting.value=false}
}
function dismissInvite() {
  inviteToken.value = ''
  const url = new URL(window.location.href)
  url.searchParams.delete('invite')
  if (selected.value) url.searchParams.set('project', selected.value)
  window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`)
}
async function acceptInvite() {
  if(acting.value) return
  acting.value=true;error.value=''
  try {const result=await api<{project:Project}>('/api/invitations/accept',{token:inviteToken.value});inviteToken.value='';window.history.replaceState(null,'','/');tab.value='board';await loadProjects(result.project.id);notice.value='已加入项目。'}
  catch(e){error.value=errorText(e)}finally{acting.value=false}
}
async function readNotification(notification:Notification) {
  if(acting.value) return
  acting.value=true;error.value=''
  try {await api(`/api/notifications/${notification.id}/read`,undefined,'POST');await loadProject()}
  catch(e){error.value=errorText(e)}finally{acting.value=false}
}
onMounted(()=>{void loadProjects();void loadDisclosure()})
watch(()=>props.account.id,()=>{
  inviteLink.value=''; inviteCopyMessage.value=''
  ++serial; ++navigationSerial; loadedId=''; projectsLoaded.value=false; drafts.value=[]; projects.value=[]; selected.value=''; members.value=[]; modules.value=[]; progress.value=[]; deliveries.value=[]; requests.value=[]; events.value=[]; notifications.value=[]; preferredModule.value=''; preferredRequest.value=''
  loading.value=true;acting.value=false;modelDisclosure.value=null;creationConsent.value=false;tab.value='home';void loadDisclosure();void loadProjects()
})
onBeforeUnmount(()=>{mounted=false;++serial;++disclosureSequence})
</script>
<template>
<div class="project-workspace">
  <header class="app-header"><a class="wordmark" href="/">Team.s<span>v2</span></a><span class="app-caption">科研协同工作台</span><div class="account-actions"><span>{{account.username}}</span><span v-if="account.is_admin" class="tag">平台管理员</span><button class="btn quiet" :disabled="busy" @click="$emit('logout')">退出登录</button></div></header>
  <div class="app-layout">
    <aside class="project-sidebar" aria-label="项目导航"><button class="nav-button home-entry" :aria-current="tab==='home'?'page':undefined" @click="goHome">我的工作台</button><p class="eyebrow">研究项目</p><label for="project-select" class="sr-only">切换项目</label><select id="project-select" v-model="selected" :disabled="loading || acting" @change="changeSelectedProject"><option v-if="!projects.length" value="">暂无项目</option><option v-for="project in projects" :key="project.id" :value="project.id">{{project.name}}</option></select>
      <nav v-if="current" aria-label="项目页面"><button v-for="item in tabs" :key="item.key" class="nav-button" :aria-current="tab===item.key?'page':undefined" @click="openDashboardProject(selected, item.key)">{{item.label}}<span v-if="item.key==='requests' && todo.length" class="nav-count">{{todo.length}}</span><span v-if="item.key==='tasks' && pendingDrafts.length" class="nav-count">{{pendingDrafts.length}}</span></button></nav>
      <button v-if="account.is_admin" class="nav-button admin-entry" :aria-current="tab==='admin'?'page':undefined" @click="openAdmin">模型用量与额度</button>
      <details ref="createProjectDetails" class="create-project"><summary>新建项目 <span aria-hidden="true">＋</span></summary><form class="new-project-form" @submit.prevent="createProject"><label for="new-project-name">项目名称</label><input id="new-project-name" v-model="projectName" required maxlength="120" placeholder="例如：城市语言景观研究"><p v-if="disclosureLoading" class="muted" role="status">正在读取数据外发告知…</p><p v-if="disclosureError" class="error" role="alert">{{disclosureError}} <button type="button" class="btn quiet" :disabled="disclosureLoading" @click="loadDisclosure">重试告知</button></p><ModelDisclosureNotice v-if="modelDisclosure" :notice="modelDisclosure" compact/><label v-if="modelDisclosure" class="consent-checkbox"><input v-model="creationConsent" type="checkbox" :disabled="acting">我已阅读并同意向 DeepSeek 外发审核数据，启用本项目 AI 审核。</label><p class="muted creation-hint">可先创建项目，稍后由负责人确认；未同意前不启用 AI 审核。</p><button class="btn" :disabled="acting || !projectName.trim() || !modelDisclosure || disclosureLoading">创建项目</button></form></details>
    </aside>
    <main class="project-main">
      <p v-if="logoutError" class="error" role="alert">{{logoutError}}</p>
      <section v-if="inviteToken" class="invitation-banner"><div><strong>你收到了一份项目邀请</strong><p>以 {{account.username}} 的身份加入受邀项目。</p></div><div class="toolbar"><button class="btn" :disabled="acting" @click="dismissInvite">忽略邀请</button><button class="btn primary" :disabled="acting" @click="acceptInvite">接受邀请并加入</button></div></section>
      <p v-if="error" class="error status-banner" role="alert">{{error}} <button class="btn quiet" :disabled="loading" @click="loadProjects()">重新加载</button></p><p v-if="notice" class="notice" role="status">{{notice}}</p>
      <p v-if="tab==='home' && loading" class="muted" role="status">正在读取你的项目…</p>
      <MyDashboard v-if="tab==='home' && !loading && projectsLoaded" :account="account" :projects="projects" @select-project="openDashboardProject($event)" @open-project="openDashboardProject" @create-project="openCreateProject" @join-project="joinFromDashboard" />
      <AdminUsagePanel v-if="account.is_admin && tab==='admin'" :key="account.id" :account-id="account.id"/>
      <div v-if="current" :hidden="tab==='admin' || tab==='home'">
        <div class="project-heading"><div><p class="eyebrow">{{leader?'项目负责人':'项目成员'}}</p><h1>{{current.name}}</h1></div><div class="toolbar"><button class="btn quiet" :disabled="loading" @click="refreshProject">刷新</button><button class="btn" :aria-expanded="showMembers" @click="showMembers=!showMembers">成员与邀请 · {{members.length}}</button><button class="btn" :aria-expanded="showNotifications" @click="showNotifications=!showNotifications">站内通知{{unread.length?` · ${unread.length} 未读`:''}}</button></div></div>
        <section v-if="showMembers" class="panel members-panel" aria-labelledby="members-title"><div class="panel-heading"><h2 id="members-title">项目成员</h2><button class="btn quiet" @click="showMembers=false">收起成员</button></div><ul class="member-list"><li v-for="member in members" :key="member.user_id"><span>{{member.username}}</span><span class="tag">{{member.role==='leader'?'负责人':'组员'}}</span></li></ul><form v-if="leader" class="toolbar invite-form" @submit.prevent="createInvite"><div class="field"><label for="invite-role">邀请角色</label><select id="invite-role" v-model="inviteRole"><option value="member">组员</option><option value="leader">负责人</option></select></div><button class="btn primary" :disabled="acting">生成一次性邀请</button></form><div v-if="inviteLink" class="field invite-result"><label for="invite-link">邀请链接（单次使用）</label><input id="invite-link" :value="inviteLink" readonly @focus="($event.target as HTMLInputElement).select()"><button type="button" class="btn" @click="copyInvite(inviteLink)">复制邀请链接</button><template v-if="inviteCode"><label for="invite-code">邀请码</label><input id="invite-code" :value="inviteCode" readonly @focus="($event.target as HTMLInputElement).select()"><button type="button" class="btn" @click="copyInvite(inviteCode)">复制邀请码</button></template><p v-if="inviteIsLocal" class="muted">这是本机地址，其他设备无法直接打开。请让对方先打开可访问的平台地址，再在“加入项目”中填写邀请码。</p><p class="muted">邀请仅能使用一次，请只发给受邀成员。每邀请一人生成一次；页面刷新后链接不会保留。</p><p v-if="inviteCopyMessage" role="status" class="muted">{{inviteCopyMessage}}</p></div></section>
        <section v-if="showNotifications" class="panel" aria-labelledby="notifications-title"><div class="panel-heading"><h2 id="notifications-title">站内通知</h2><button class="btn quiet" @click="showNotifications=false">收起通知</button></div><p v-if="notificationNavigationMessage" class="notice" role="status">{{notificationNavigationMessage}}</p><p v-if="!notifications.length" class="empty">暂时没有通知。</p><ul class="notification-list"><li v-for="notification in notifications" :key="notification.id" :class="{unread:!notification.read_at}"><div><p>{{notification.message}}</p><time>{{dateText(notification.created_at)}}</time></div><button v-if="notificationTarget(notification)" class="btn quiet" @click="openNotification(notification)">{{notificationTarget(notification)?.label}} →</button><button v-if="!notification.read_at" class="btn quiet" :disabled="acting" @click="readNotification(notification)">标为已读</button><span v-else class="muted">已读</span></li></ul></section>
        <p v-if="loading" class="muted" role="status">正在同步项目记录…</p>
        <template v-if="tab==='board'">
          <ProjectSetupGuide v-if="leader" :key="selected" :project-id="selected" :members="members" :deliveries="deliveries" :loading="loading" :project-error="error" :refresh-key="agentPageVersion" @navigate="tab=$event" @open-members="openMembers" />
          <p v-if="reviewError" class="error" role="alert">审核进度读取失败：{{reviewError}} <button class="btn quiet" :disabled="reviewRefreshing || loading || acting" @click="retryReview">重试读取审核进度</button></p>
          <section class="board-intro"><div><h2>项目看板</h2><p class="muted">查看分工、交付进度和待办事项。</p></div><div class="board-count"><strong>{{modules.length}}</strong><span>个分工模块</span></div></section>
          <template v-if="modules.length && !loading && !error">
            <section class="board-overview" aria-labelledby="board-overview-title">
              <div class="board-section-title"><div><p class="eyebrow">项目进展</p><h2 id="board-overview-title">交付概览</h2></div><p class="muted">进度按最新回报，交付按各模块最新正式版本统计</p></div>
              <div class="board-metrics">
                <button class="board-metric" type="button" @click="filterBoard('all')"><span>分工模块</span><strong>{{ modules.length }}</strong><small>查看全部任务 →</small></button>
                <button class="board-metric" type="button" @click="filterBoard('active')"><span>进行中</span><strong>{{ modules.filter(module => ['planning', 'writing', 'checking'].includes(stage(module.id)?.stage ?? '')).length }}</strong><small>按成员最新进度回报</small></button>
                <button class="board-metric" type="button" @click="filterBoard('none')"><span>尚未交付</span><strong>{{ modules.filter(module => !latestDelivery(module.id)).length }}</strong><small>无正式交付的模块</small></button>
                <button class="board-metric" type="button" @click="filterBoard('reviewing')"><span>审核中</span><strong>{{ modules.filter(module => boardReviewState(latestDelivery(module.id)) === 'reviewing').length }}</strong><small>最新交付 AI 审核中</small></button>
                <button class="board-metric board-metric-attention" type="button" @click="filterBoard('incomplete')"><span>审核未完成</span><strong>{{ modules.filter(module => boardReviewState(latestDelivery(module.id)) === 'incomplete').length }}</strong><small>部分失败、暂停或待重试</small></button>
                <button class="board-metric board-metric-attention" type="button" @click="filterBoard('unknown')"><span>状态待确认</span><strong>{{ modules.filter(module => boardReviewState(latestDelivery(module.id)) === 'unknown').length }}</strong><small>审核状态或进度未读取</small></button>
                <button class="board-metric board-metric-attention" type="button" @click="filterBoard('returned')"><span>已退回</span><strong>{{ modules.filter(module => boardReviewState(latestDelivery(module.id)) === 'returned').length }}</strong><small>最新交付已退回</small></button>
                <button class="board-metric" type="button" @click="filterBoard('pending')"><span>待终审</span><strong>{{ modules.filter(module => latestDelivery(module.id)?.review_status === 'pending_final_review').length }}</strong><small>最新交付待负责人终审</small></button>
                <button class="board-metric" type="button" @click="filterBoard('adopted')"><span>已采用</span><strong>{{ modules.filter(module => latestDelivery(module.id)?.review_status === 'adopted').length }}</strong><small>最新交付已采用</small></button>
              </div>
            </section>
            <section v-if="modules.some(module => ['incomplete','unknown','returned'].includes(boardReviewState(latestDelivery(module.id))))" class="panel board-review-attention" aria-labelledby="board-review-attention-title">
              <div class="panel-heading"><div><p class="eyebrow">审核跟进</p><h2 id="board-review-attention-title">需要查看的交付</h2></div></div>
              <p class="muted">显示最新交付的审核未完成、状态待确认和退回记录。具体检查是否覆盖，请进入交付审核报告查看。</p>
              <ul class="decision-list"><li v-for="module in modules.filter(item => ['incomplete','unknown','returned'].includes(boardReviewState(latestDelivery(item.id))))" :key="module.id"><div><strong>{{ module.name }}</strong><p>v{{ latestDelivery(module.id)?.version }} · {{ boardReviewLabel(latestDelivery(module.id)) }}</p></div><button class="btn" @click="preferredModule=module.id;tab='tasks'">查看交付</button></li></ul>
            </section>
            <div class="board-insights">
              <section class="panel board-dependencies" aria-labelledby="board-dependencies-title">
                <div class="panel-heading"><div><p class="eyebrow">上下游交接</p><h2 id="board-dependencies-title">模块依赖</h2></div><button class="btn quiet" @click="tab='plan'">查看方案与分工 →</button></div>
                <DependencyGraph :modules="modules" />
              </section>
              <section class="panel board-deadlines" aria-labelledby="board-deadlines-title">
                <div class="panel-heading"><div><p class="eyebrow">时间安排</p><h2 id="board-deadlines-title">截止节点</h2></div><button class="btn quiet" @click="tab='tasks'">查看任务 →</button></div>
                <p class="muted">按截止时间排序，显示最早的 5 个模块。</p>
                <ul v-if="modules.some(module => module.deadline && Number.isFinite(Date.parse(module.deadline)))" class="deadline-list">
                  <li v-for="module in modules.filter(item => item.deadline && Number.isFinite(Date.parse(item.deadline))).slice().sort((a,b) => Date.parse(a.deadline!) - Date.parse(b.deadline!)).slice(0,5)" :key="module.id">
                    <div><button class="text-button" @click="preferredModule=module.id;tab='tasks'">{{ module.name }}</button><p>{{ module.assignee_ids.map(name).join('、') || '未指定负责人' }}</p></div><time :datetime="module.deadline ?? undefined">{{ dateText(module.deadline) }}</time>
                  </li>
                </ul>
                <p v-else class="empty">当前模块尚未设置截止时间。</p>
              </section>
            </div>
            <section v-if="leader" class="panel board-decisions" aria-labelledby="board-decisions-title">
              <div class="panel-heading"><div><p class="eyebrow">负责人决策</p><h2 id="board-decisions-title">待终审交付</h2></div><button class="btn quiet" @click="tab='tasks'">查看任务与交付 →</button></div>
              <p class="muted">显示各模块最新正式交付中等待终审的版本。</p>
              <ul v-if="modules.some(module => latestDelivery(module.id)?.review_status === 'pending_final_review')" class="decision-list">
                <li v-for="module in modules.filter(item => latestDelivery(item.id)?.review_status === 'pending_final_review')" :key="module.id"><div><strong>{{ module.name }}</strong><p>v{{ latestDelivery(module.id)?.version }} · {{ latestDelivery(module.id)?.filename }}</p></div><button class="btn" @click="preferredModule=module.id;tab='tasks'">查看交付</button></li>
              </ul>
              <p v-else class="empty">当前没有待终审的最新交付。</p>
            </section>
          </template>
          <section v-if="leader" class="panel bottleneck-panel" aria-labelledby="bottleneck-title">
            <div class="panel-heading"><h2 id="bottleneck-title">超时卡点<span v-if="bottlenecks?.items.length" class="bottleneck-count"> · {{bottlenecks.items.length}}</span></h2><button class="btn quiet" :disabled="bottleneckRefreshing || loading || acting" @click="refreshBottlenecks">刷新卡点</button></div>
            <p v-if="bottleneckError" class="error" role="alert">卡点读取失败：{{bottleneckError}} <button class="btn quiet" :disabled="bottleneckRefreshing || loading || acting" @click="refreshBottlenecks">重试读取卡点</button></p>
            <p v-else-if="!bottlenecks" class="muted" role="status">正在读取卡点…</p>
            <template v-if="bottlenecks"><p class="muted">检测于 {{dateText(bottlenecks.evaluated_at)}}</p><p v-if="!bottlenecks.items.length" class="empty">当前没有超时卡点。</p><ul v-else class="compact-list bottleneck-list"><li v-for="item in bottlenecks.items" :key="`${item.kind}:${item.request_id ?? item.module_id}`"><div><strong>{{bottleneckText(item)}}</strong><p>{{item.title}}</p><time>超时起点 · {{dateText(item.since)}}</time></div><button class="btn quiet" @click="openBottleneck(item)">{{item.request_id?'处理需求':'处理交付'}} →</button></li></ul></template>
          </section>
          <div v-if="!modules.length && !loading" class="panel empty"><h3>还没有分工</h3><p>{{leader?'在“方案与分工”中填写研究目标并安排任务。':'负责人发布方案后，分工将在这里显示。'}}</p><button v-if="leader" class="btn primary" @click="tab='plan'">制定方案与分工</button></div>
          <section v-else ref="boardFilterAnchor" class="board-filter-results" aria-label="分工筛选结果"><div class="board-filter-heading"><h2>{{filterLabels[boardFilter]}} · {{filteredModules.length}}</h2><button v-if="boardFilter!=='all'" class="btn quiet" @click="filterBoard('all')">清除筛选</button></div><p v-if="!filteredModules.length" class="empty">没有符合条件的模块。</p><div class="module-grid" aria-label="分工模块看板"><article v-for="module in filteredModules" :key="module.id" class="module-card" :class="{bottleneck:moduleBottlenecks(module.id).length > 0}"><div class="toolbar"><span class="module-format">{{module.delivery_format.toUpperCase()}}</span><span class="tag" :class="{submitted:stage(module.id)?.stage==='submitted'}">{{stageLabels[stage(module.id)?.stage ?? 'not_started']}}</span></div><h3>{{module.name}}</h3><ul v-if="moduleBottlenecks(module.id).length" class="module-bottlenecks" aria-label="模块超时卡点"><li v-for="item in moduleBottlenecks(module.id)" :key="`${item.kind}:${item.request_id ?? item.delivery_id ?? item.module_id}`">{{bottleneckText(item)}}</li></ul><p class="module-goal">{{module.goal}}</p><p class="muted">负责人 · {{module.assignee_ids.map(name).join('、')}}</p><p class="muted">截止 · {{dateText(module.deadline)}}</p><div class="last-record"><template v-if="stage(module.id)?.last_report"><p>{{stage(module.id)?.last_report?.summary}}</p><span>{{progressSource(stage(module.id)!.last_report!)}} · {{dateText(stage(module.id)?.last_report?.created_at)}}</span></template><p v-else class="muted">尚无进度回报</p></div><p class="muted">交付 · <template v-if="latestDelivery(module.id)">v{{latestDelivery(module.id)!.version}} · {{reviewStatusText(latestDelivery(module.id)!.review_status)}}</template><template v-else>尚未提交</template></p><DeliveryReviewStatus v-if="latestDelivery(module.id)" :status="latestDelivery(module.id)!.review_status" :progress="latestDelivery(module.id)!.review_progress" hide-status /><DeliveryVersionBinding v-if="latestDelivery(module.id)" :delivery="latestDelivery(module.id)!" compact /><button class="btn quiet" @click="preferredModule=module.id;tab='tasks'">查看任务与交付 →</button></article></div></section>
          <div class="board-bottom"><section class="panel"><div class="panel-heading"><h2>待我处理</h2><button class="btn quiet" @click="tab='requests'">查看协作需求</button></div><p v-if="!todo.length && !pendingDrafts.length" class="empty">当前没有待你处理的事项。</p><ul class="compact-list"><li v-for="draft in pendingDrafts" :key="draft.id"><button class="text-button" @click="preferredModule=draft.module_id;tab='tasks'">确认交付稿 · {{draft.filename}}</button><span class="tag">待本人确认</span></li><li v-for="request in todo.slice(0,8)" :key="request.id"><button class="text-button" @click="tab='requests'">{{request.title}}</button><span class="tag">{{requestLabels[request.status]}}</span></li></ul></section><section class="panel"><div class="panel-heading"><h2>最近活动</h2><button class="btn quiet" @click="tab='timeline'">完整时间线</button></div><ul class="compact-list"><li v-for="event in events.slice(-6).reverse()" :key="event.id"><span>{{eventActor(event)}} · {{activityLabels[event.event_type] ?? event.event_type}}</span><time>{{dateText(event.occurred_at)}}</time></li></ul></section></div>
        </template>
        <KeepAlive :key="`plan:${account.id}`"><PlanPanel v-if="tab==='plan'" :key="selected" :project-id="selected" :account-id="account.id" :members="members" :leader="leader" @changed="loadProject"/></KeepAlive>
        <KeepAlive :key="`spec:${account.id}`"><SpecPanel v-if="tab==='spec'" :key="selected" :project-id="selected" :account-id="account.id" :leader="leader" @changed="loadProject"/></KeepAlive>
        <TaskPanel ref="taskPanel" v-if="tab==='tasks'" :initial-module-id="preferredModule" :key="selected" :project-id="selected" :members="members" :account-id="account.id" @changed="loadProject"/>
        <ProjectLinkagePanel v-if="tab==='linkage'" :key="`${selected}:${account.id}`" :project-id="selected" :account-id="account.id" :leader="leader" :members="members" :modules="modules" @changed="loadProject" @open-requests="tab='requests'"/>
        <RequestPanel ref="requestPanel" v-if="tab==='requests'" :key="selected" :project-id="selected" :members="members" :account-id="account.id" :initial-request-id="preferredRequest" @changed="loadProject"/>
        <AgentPanel v-if="tab==='agents'" :key="`${selected}:${agentPageVersion}`" :project-id="selected" :account-id="account.id" @changed="loadProject"/>
        <EventTimeline v-if="tab==='timeline'" :key="selected" :project-id="selected" :members="members" :modules="modules" :deliveries="deliveries" :leader="leader"/>
      </div>
      <section v-else-if="!loading && tab!=='admin' && tab!=='home'" class="panel welcome-panel"><p class="eyebrow">研究项目</p><h1>还没有项目</h1><p>创建项目，或使用负责人发来的邀请链接加入团队。</p><button class="btn primary welcome-action" @click="openCreateProject">新建项目</button></section>
    </main>
  </div>
</div>
</template>

<style scoped>
.new-project-form>*{grid-column:1/-1}.consent-checkbox{display:flex;align-items:flex-start;gap:8px;font-size:12px;line-height:1.7}.consent-checkbox input{margin-top:5px;flex-shrink:0}.creation-hint{font-size:12px;line-height:1.7;margin:0}.admin-entry{margin-top:20px}
</style>
