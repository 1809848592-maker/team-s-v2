<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type { Account } from '../api/auth'
import { api, dateText, projectPath, stageLabels } from '../api/client'
import type { CollaborationRequest, Delivery, DraftView, Member, Module, ModuleProgress, Project, ProjectEvent, ProjectModelDisclosure } from '../api/types'

const props = defineProps<{account: Account; projects: Project[]}>()
const emit = defineEmits<{
  'select-project': [projectId: string]
  'create-project': []
  'open-project': [projectId: string, tab: string, targetId?: string]
  'join-project': [value: string]
}>()
interface ProjectData {
  project: Project
  members: Member[] | null
  modules: Module[] | null
  progress: ModuleProgress[] | null
  deliveries: Delivery[] | null
  drafts: DraftView[] | null
  requests: CollaborationRequest[] | null
  events: ProjectEvent[] | null
  disclosure: ProjectModelDisclosure | null | undefined
}
const data = ref<ProjectData[]>([])
const loading = ref(false)
const startSteps = [
  {title:'创建或加入项目'},
  {title:'邀请成员，安排分工'},
  {title:'设置规范，提交成果'},
]
const joinValue = ref('')
const showAllPending = ref(false), showAllTasks = ref(false)
const joinDetails = ref<HTMLDetailsElement | null>(null)
function openJoin() {
  if (!joinDetails.value) return
  joinDetails.value.open = true
  joinDetails.value.scrollIntoView({block:'nearest'})
  joinDetails.value.querySelector<HTMLInputElement>('input')?.focus()
}
let serial = 0
let controller: AbortController | undefined

async function load() {
  controller?.abort()
  const current = new AbortController()
  controller = current
  const sequence = ++serial
  const accountId = props.account.id
  const projects = [...props.projects]
  data.value = []
  if (!projects.length) { loading.value = false; return }
  loading.value = true
  // Bound parallelism so that a large project list does not flood the service.
  const rows: ProjectData[] = []
  for (let start = 0; start < projects.length; start += 4) {
    const batch = await Promise.all(projects.slice(start, start + 4).map(async project => {
      const base = projectPath(project.id)
      const results = await Promise.allSettled([
        api<Module[]>(`${base}/modules`, undefined, undefined, current.signal),
        api<ModuleProgress[]>(`${base}/progress`, undefined, undefined, current.signal),
        api<Delivery[]>(`${base}/deliveries`, undefined, undefined, current.signal),
        api<DraftView[]>(`${base}/drafts`, undefined, undefined, current.signal),
        api<CollaborationRequest[]>(`${base}/requests`, undefined, undefined, current.signal),
        api<ProjectEvent[]>(`${base}/events?actor_kind=participant&limit=6`, undefined, undefined, current.signal),
        api<Member[]>(`${base}/members`, undefined, undefined, current.signal),
      ])
      const value = <T,>(index: number): T | null => results[index]?.status === 'fulfilled' ? results[index].value as T : null
      const deliveries = value<Delivery[]>(2)
      let disclosure: ProjectModelDisclosure | null | undefined
      if (project.role === 'leader' && deliveries?.some(d => d.review_status === 'ai_review_partial_failure')) {
        try { disclosure = await api<ProjectModelDisclosure>(`${base}/model-disclosure`, undefined, undefined, current.signal) }
        catch { disclosure = null }
      }
      return {project, modules:value<Module[]>(0), progress:value<ModuleProgress[]>(1), deliveries, drafts:value<DraftView[]>(3), requests:value<CollaborationRequest[]>(4), events:value<ProjectEvent[]>(5), members:value<Member[]>(6), disclosure}
    }))
    if (current.signal.aborted || sequence !== serial || accountId !== props.account.id) return
    rows.push(...batch)
  }
  if (current.signal.aborted || sequence !== serial || accountId !== props.account.id) return
  data.value = rows
  loading.value = false
}
watch(() => [props.account.id, ...props.projects.map(p => `${p.id}:${p.name}:${p.role}`)], () => { void load() }, { immediate: true })
onBeforeUnmount(() => { ++serial; controller?.abort() })

const partial = computed(() => data.value.some(row => Object.values(row).some(value => value === null)))
const tasks = computed(() => data.value.flatMap(row => (row.modules ?? [])
  .filter(module => module.assignee_ids.includes(props.account.id))
  .map(module => {
    const stage = row.progress?.find(p => p.module_id === module.id)?.stage
    const latest = (row.deliveries ?? []).filter(d => d.module_id === module.id).reduce<Delivery | undefined>((a, b) => !a || b.version > a.version ? b : a, undefined)
    const returned = latest && ['returned', 'final_returned'].includes(latest.review_status ?? '')
    // A failed read is not evidence that the task is complete or overdue.
    const known = row.progress !== null && stage !== undefined && row.deliveries !== null
    const finished = !returned && (latest?.review_status === 'adopted' || stage === 'submitted')
    const deadline = module.deadline ? Date.parse(module.deadline) : NaN
    const remaining = deadline - Date.now()
    const group = !known ? '状态待确认' : finished ? '已提交' : Number.isNaN(deadline) ? '稍后处理' : remaining < 0 ? '已逾期' : remaining <= 7 * 86400000 ? '7 天内截止' : '稍后处理'
    return {project:row.project, module, stage, group}
  }))
  .sort((a,b) => ['已逾期', '7 天内截止', '稍后处理', '状态待确认', '已提交'].indexOf(a.group) - ['已逾期', '7 天内截止', '稍后处理', '状态待确认', '已提交'].indexOf(b.group) || (a.module.deadline ?? '9999').localeCompare(b.module.deadline ?? '9999')))
const taskGroups = computed(() => {
  const visible = showAllTasks.value ? tasks.value : tasks.value.slice(0, 8)
  return ['已逾期', '7 天内截止', '稍后处理', '状态待确认', '已提交'].map(name => ({name, items:visible.filter(item => item.group === name)})).filter(group => group.items.length)
})
const pending = computed(() => data.value.flatMap(row => {
  const drafts = (row.drafts ?? []).filter(d => d.owner_id === props.account.id && d.status === 'pending_confirmation')
    .map(d => ({key:`draft:${d.id}`, title:`确认交付稿 · ${d.filename}`, project:row.project, tab:'tasks', targetId:d.module_id, label:'待本人确认'}))
  const requests = (row.requests ?? []).filter(r => r.status === 'responded' ? r.created_by === props.account.id
    : r.status === 'accepted' ? r.accepted_by === props.account.id
    : r.status === 'open' && (r.target_user_id === props.account.id || (row.modules ?? []).some(m => m.id === r.target_module_id && m.assignee_ids.includes(props.account.id))))
    .map(r => ({key:`request:${r.id}`, title:r.title, project:row.project, tab:'requests', targetId:r.id, label:r.status === 'responded' ? '待确认解决' : '待回应'}))
  const latest = new Map<string, Delivery>()
  for (const delivery of row.deliveries ?? []) {
    const previous = latest.get(delivery.module_id)
    if (!previous || delivery.version > previous.version) latest.set(delivery.module_id, delivery)
  }
  const reviews = [...latest.values()].flatMap(delivery => {
    const leaders = (row.members ?? []).filter(member => member.role === 'leader')
    const finalReview = delivery.review_status === 'pending_final_review' && row.members !== null
      && leaders.some(member => member.user_id === props.account.id)
      && (delivery.submitted_by !== props.account.id || leaders.length === 1)
    const assigned = (row.modules ?? []).some(module => module.id === delivery.module_id && module.assignee_ids.includes(props.account.id))
    const returned = (delivery.review_status === 'returned' || delivery.review_status === 'final_returned') && (delivery.submitted_by === props.account.id || assigned)
    const responsible = delivery.submitted_by === props.account.id || assigned
    const failed = delivery.review_status === 'ai_review_partial_failure' && delivery.review_progress?.status === 'failed'
    const consentNeeded = failed && row.project.role === 'leader' && row.disclosure?.project_consent === null
    const needsAttention = failed && responsible
    if (consentNeeded || needsAttention) return [{key:`delivery:${delivery.id}`, title:`查看未完成的审核 · ${delivery.filename}`, project:row.project, tab:'tasks', targetId:delivery.module_id, label:consentNeeded ? '待负责人确认数据外发' : '查看原因并处理'}]
    if (!finalReview && !returned) return []
    return [{key:`delivery:${delivery.id}`, title:`${finalReview ? '终审交付' : '处理退回交付'} · ${delivery.filename}`, project:row.project, tab:'tasks', targetId:delivery.module_id, label:finalReview ? '待终审' : '待修改'}]
  })
  return [...drafts, ...requests, ...reviews]
}))
const labels: Record<string,string> = {project_created:'创建了项目',plan_published:'发布了方案',module_updated:'更新了分工',spec_published:'发布了团队规范',delivery_submitted:'提交了交付',delivery_final_reviewed:'完成了一次终审',request_created:'发起了协作需求',request_responded:'回应了协作需求',request_resolved:'确认了需求解决',progress_reported:'更新了进度',agent_draft_uploaded:'上传了待确认交付稿',member_joined:'有成员加入项目'}
const activity = computed(() => data.value.flatMap(row => (row.events ?? [])
  .filter(event => labels[event.event_type])
  .map(event => ({project:row.project, event, label:labels[event.event_type]!})))
  .sort((a,b) => Date.parse(b.event.occurred_at) - Date.parse(a.event.occurred_at)).slice(0, 8))
function submitJoin() { const value = joinValue.value.trim(); if (value) emit('join-project', value) }
</script>

<template>
  <div class="my-dashboard">
    <header class="dashboard-heading">
      <div><h1>我的工作台</h1><p>查看任务、待办和项目动态。</p></div>
      <div class="dashboard-actions"><button class="btn primary" @click="emit('create-project')">新建项目</button><details ref="joinDetails" class="join-project"><summary>加入项目</summary><form @submit.prevent="submitJoin"><label for="join-project-input">邀请链接或邀请码</label><input id="join-project-input" v-model="joinValue" placeholder="粘贴邀请链接或邀请码" required><button class="btn" type="submit">继续加入</button></form></details></div>
    </header>
    <p v-if="loading" class="muted" role="status">正在汇总你的项目…</p>
    <section v-else-if="!projects.length" class="dashboard-empty panel" aria-labelledby="dashboard-start-title">
      <div class="dashboard-empty-intro"><h2 id="dashboard-start-title">还没有项目</h2><p>创建项目，或使用邀请链接加入团队。</p><div class="dashboard-empty-actions"><button class="btn primary" @click="emit('create-project')">创建项目</button><button class="btn" @click="openJoin">使用邀请加入</button></div></div>
      <div class="dashboard-start-preview"><p class="eyebrow">项目准备</p><p class="dashboard-start-caption">可以按需完成以下步骤。</p><ol class="dashboard-start-steps"><li v-for="(step, index) in startSteps" :key="step.title"><span>{{ index + 1 }}</span><div><strong>{{ step.title }}</strong></div></li></ol></div>
    </section>
    <template v-else>
      <div v-if="partial" class="dashboard-warning" role="status">部分项目加载失败，当前仅显示已加载的内容。 <button class="text-button" @click="load">重试</button></div>
      <div class="dashboard-grid">
        <section class="panel dashboard-card" aria-labelledby="dashboard-todo"><div class="dashboard-section-heading"><div><h2 id="dashboard-todo">待我处理</h2></div><span v-if="!partial" class="dashboard-count">{{ pending.length }}</span></div><ul v-if="pending.length" class="dashboard-list"><li v-for="item in (showAllPending ? pending : pending.slice(0, 8))" :key="item.key"><button class="dashboard-link" @click="emit('open-project', item.project.id, item.tab, item.targetId)"><span><strong>{{ item.title }}</strong><small>{{ item.project.name }} · {{ item.label }}</small></span><span aria-hidden="true">→</span></button></li></ul><p v-else class="dashboard-empty-text">{{ partial ? '已加载的记录中没有待处理事项。' : '当前没有待你处理的事项。' }}</p><button v-if="pending.length > 8" class="dashboard-more" @click="showAllPending = !showAllPending">{{ showAllPending ? '收起待办' : `查看全部 ${pending.length} 条待办` }}</button></section>
        <section class="panel dashboard-card" aria-labelledby="dashboard-tasks"><div class="dashboard-section-heading"><div><h2 id="dashboard-tasks">我的任务</h2></div><span v-if="!partial" class="dashboard-count">{{ tasks.length }}</span></div><div v-if="tasks.length"><section v-for="group in taskGroups" :key="group.name" class="task-group"><h3>{{ group.name }}</h3><ul class="dashboard-list"><li v-for="item in group.items" :key="`${item.project.id}:${item.module.id}`"><button class="dashboard-link" @click="emit('open-project', item.project.id, 'tasks', item.module.id)"><span><strong>{{ item.module.name }}</strong><small>{{ item.project.name }} · {{ item.stage ? (stageLabels[item.stage] ?? item.stage) : '进度未读取' }} · 截止 {{ item.module.deadline ? dateText(item.module.deadline) : '未设置' }}</small></span><span aria-hidden="true">→</span></button></li></ul></section></div><p v-else class="dashboard-empty-text">{{ partial ? '已加载的项目中没有你的分工。' : '分配给你的任务会显示在这里。' }}</p><button v-if="tasks.length > 8" class="dashboard-more" @click="showAllTasks = !showAllTasks">{{ showAllTasks ? '收起任务' : `查看全部 ${tasks.length} 项任务` }}</button></section>
        <section class="panel dashboard-card" aria-labelledby="dashboard-projects"><div class="dashboard-section-heading"><div><h2 id="dashboard-projects">我的项目</h2></div><span class="dashboard-count">{{ projects.length }}</span></div><ul class="dashboard-list"><li v-for="project in projects" :key="project.id"><button class="dashboard-link" @click="emit('select-project', project.id)"><span><strong>{{ project.name }}</strong><small>{{ project.role === 'leader' ? '项目负责人' : '项目成员' }}</small></span><span aria-hidden="true">→</span></button></li></ul></section>
        <section class="panel dashboard-card" aria-labelledby="dashboard-activity"><div class="dashboard-section-heading"><div><h2 id="dashboard-activity">最近更新</h2></div></div><ul v-if="activity.length" class="dashboard-list"><li v-for="item in activity" :key="`${item.project.id}:${item.event.id}`"><button class="dashboard-link" @click="emit('open-project', item.project.id, 'timeline')"><span><strong>{{ item.label }}</strong><small>{{ item.project.name }} · {{ dateText(item.event.occurred_at) }}</small></span><span aria-hidden="true">→</span></button></li></ul><p v-else class="dashboard-empty-text">{{ partial ? '已加载的记录中暂无更新。' : '暂无项目动态。' }}</p></section>
      </div>
    </template>
  </div>
</template>

<style scoped>
.my-dashboard { max-width: 1320px; }
.dashboard-heading { display:flex; justify-content:space-between; gap:28px; align-items:flex-end; margin-bottom:30px; }
.dashboard-heading .eyebrow,.dashboard-section-heading .eyebrow { margin:0 0 9px; font-size:11px; }
.dashboard-heading h1 { font-size:clamp(28px,3vw,38px); line-height:1.3; }
.dashboard-heading p:last-child,.dashboard-empty p:not(.eyebrow) { color:var(--muted); line-height:1.7; margin:12px 0 0; }
.dashboard-actions { display:flex; gap:10px; align-items:flex-start; flex-wrap:wrap; }
.join-project { position:relative; }
.join-project summary { display:flex; align-items:center; justify-content:center; list-style:none; cursor:pointer; min-height:38px; padding:8px 15px; border:1px solid var(--line); border-radius:7px; background:#fff; font-size:13px; font-weight:600; }
.join-project summary::-webkit-details-marker { display:none; }
.join-project summary:focus-visible { outline:3px solid var(--teal); outline-offset:3px; }
.join-project form { position:absolute; right:0; z-index:5; top:calc(100% + 8px); display:grid; gap:10px; width:min(320px,80vw); padding:18px; background:#fff; border:1px solid var(--line); border-radius:10px; box-shadow:0 12px 32px rgba(24,47,66,.13); }
.join-project label { font-size:13px; font-weight:600; }
.dashboard-grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:18px; }
.dashboard-card { margin:0; min-height:200px; }
.dashboard-section-heading { display:flex; justify-content:space-between; align-items:center; gap:16px; margin-bottom:18px; }
.dashboard-count { color:#207b78; background:#e7f3f3; border-radius:999px; min-width:32px; height:32px; display:grid; place-items:center; font-size:13px; font-weight:700; }
.task-group h3 { margin:16px 0 0; color:var(--muted); font-size:12px; }
.dashboard-list { list-style:none; margin:0; padding:0; }
.dashboard-list li + li { border-top:1px solid var(--line); }
.dashboard-link { display:flex; align-items:center; justify-content:space-between; gap:16px; width:100%; border:0; background:transparent; color:var(--ink); text-align:left; padding:13px 0; }
.dashboard-link:hover strong,.dashboard-link:hover > span:last-child { color:var(--teal); }
.dashboard-link strong { display:block; font-size:14px; line-height:1.55; overflow-wrap:anywhere; }
.dashboard-link small { display:block; margin-top:5px; color:var(--muted); line-height:1.55; font-size:12px; overflow-wrap:anywhere; }
.dashboard-link > span:last-child { color:var(--muted); }
.dashboard-empty { display:grid; grid-template-columns:minmax(0,1.05fr) minmax(280px,.95fr); gap:clamp(30px,5vw,72px); align-items:center; padding:clamp(28px,5vw,60px); background:linear-gradient(120deg,#fff 55%,#f0f8f8 100%); }
.dashboard-empty h2 { max-width:430px; font-size:clamp(23px,2.4vw,31px); line-height:1.45; }
.dashboard-empty-actions { display:flex; flex-wrap:wrap; gap:10px; margin-top:26px; }
.dashboard-start-preview { border-left:1px solid #d4e6e8; padding-left:clamp(24px,4vw,48px); }
.dashboard-start-preview .eyebrow { margin:0 0 8px; font-size:11px; }
.dashboard-empty .dashboard-start-caption { margin:0; font-size:12px; color:var(--muted); }
.dashboard-start-steps { list-style:none; display:grid; gap:22px; margin:26px 0 0; padding:0; counter-reset:none; }
.dashboard-start-steps li { display:grid; grid-template-columns:30px minmax(0,1fr); gap:14px; }
.dashboard-start-steps li > span { display:grid; place-items:center; width:30px; height:30px; border:1px solid #c8e2e2; background:#fff; border-radius:50%; color:#207b78; font-size:12px; font-weight:700; }
.dashboard-start-steps strong { display:block; font-size:14px; line-height:1.5; }
.dashboard-empty .dashboard-start-steps p { margin:4px 0 0; font-size:12px; line-height:1.7; color:var(--muted); }
@media(max-width:760px) { .dashboard-empty { grid-template-columns:1fr; } .dashboard-start-preview { border-left:0; border-top:1px solid #d4e6e8; padding:24px 0 0; } }
.dashboard-more { margin-top:12px; padding:0; border:0; background:transparent; color:var(--teal); font-size:13px; font-weight:600; }
.dashboard-empty-text { color:var(--muted); font-size:13px; line-height:1.8; margin:24px 0; }
.dashboard-warning { border-left:3px solid #b98532; background:#fff8e8; padding:12px 16px; margin-bottom:18px; font-size:13px; line-height:1.7; }
@media(max-width:850px) { .dashboard-heading { align-items:flex-start; flex-direction:column; } }
@media(max-width:640px) { .dashboard-grid { grid-template-columns:1fr; } .dashboard-card { min-height:0; } .join-project form { position:static; width:min(320px, calc(100vw - 40px)); margin-top:8px; } }
</style>
