<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { api, projectPath } from '../api/client'
import type { AgentInfo, Delivery, Member, PlanVersion, SpecVersion } from '../api/types'

const props = defineProps<{ projectId: string; members: Member[]; deliveries: Delivery[]; loading: boolean; projectError?: string; refreshKey?: number }>()
const emit = defineEmits<{ navigate: [tab: string]; 'open-members': [] }>()
type Status = 'done' | 'pending' | 'loading' | 'error'
const plan = ref<Status>('loading'), spec = ref<Status>('loading'), agent = ref<Status>('loading')
let sequence = 0
let aborter: AbortController | undefined
async function loadSetup() {
  const owner = ++sequence
  aborter?.abort()
  const request = new AbortController()
  aborter = request
  plan.value = spec.value = agent.value = 'loading'
  const path = projectPath(props.projectId)
  const results = await Promise.allSettled([
    api<PlanVersion[]>(`${path}/plan/versions`, undefined, undefined, request.signal),
    api<SpecVersion[]>(`${path}/spec/versions`, undefined, undefined, request.signal),
    api<AgentInfo[]>(`${path}/agents`, undefined, undefined, request.signal),
  ])
  if (owner !== sequence || request.signal.aborted) return
  const [plans, specs, agents] = results
  plan.value = plans.status === 'fulfilled' ? (plans.value.length ? 'done' : 'pending') : 'error'
  spec.value = specs.status === 'fulfilled' ? (specs.value.length ? 'done' : 'pending') : 'error'
  agent.value = agents.status === 'fulfilled' ? (agents.value.some(item => !item.revoked_at) ? 'done' : 'pending') : 'error'
}
watch(() => [props.projectId, props.refreshKey], () => { void loadSetup() }, { immediate: true })
onBeforeUnmount(() => { ++sequence; aborter?.abort() })
const projectStatus = (done: boolean): Status => props.loading ? 'loading' : props.projectError ? 'error' : done ? 'done' : 'pending'
const memberStatus = computed(() => projectStatus(props.members.length > 1))
const deliveryStatus = computed(() => projectStatus(props.deliveries.length > 0))
const statusText: Record<Status, string> = { done: '已完成', pending: '', loading: '正在读取', error: '无法读取' }
const stepStatus = (status: Status, pending: string) => status === 'pending' ? pending : statusText[status]
const hasFailure = computed(() => [plan.value, spec.value, agent.value].includes('error'))
</script>
<template>
  <section class="setup-guide panel" aria-labelledby="setup-guide-title">
    <div class="setup-heading"><div><p class="eyebrow">项目启动</p><h2 id="setup-guide-title">准备工作</h2><p class="setup-description">根据项目需要完成以下步骤。</p></div><button v-if="hasFailure" class="btn quiet" type="button" @click="loadSetup">重新读取状态</button></div>
    <ol class="setup-steps">
      <li><div class="step-title"><span class="step-number">1</span><h3>邀请成员</h3><span class="step-status" :class="memberStatus">{{ stepStatus(memberStatus, '暂无其他成员') }}</span></div><p>邀请负责人或组员加入项目。</p><button type="button" class="step-link" @click="emit('open-members')">成员与邀请 →</button></li>
      <li><div class="step-title"><span class="step-number">2</span><h3>方案与分工</h3><span class="step-status" :class="plan">{{ stepStatus(plan, '未发布') }}</span></div><p>填写研究目标，安排分工。</p><button type="button" class="step-link" @click="emit('navigate', 'plan')">制定方案 →</button></li>
      <li><div class="step-title"><span class="step-number">3</span><h3>团队规范</h3><span class="step-status" :class="spec">{{ stepStatus(spec, '未发布') }}</span></div><p>设置写作、格式和交接要求。</p><button type="button" class="step-link" @click="emit('navigate', 'spec')">设置规范 →</button></li>
      <li><div class="step-title"><span class="step-number">4</span><h3>接入智能体</h3><span class="step-status" :class="agent">{{ stepStatus(agent, '无有效智能体') }}</span></div><p>可选：登记你使用的智能体。</p><button type="button" class="step-link" @click="emit('navigate', 'agents')">我的智能体 →</button></li>
      <li><div class="step-title"><span class="step-number">5</span><h3>提交成果</h3><span class="step-status" :class="deliveryStatus">{{ stepStatus(deliveryStatus, '未提交') }}</span></div><p>确认内容后，提交项目成果。</p><button type="button" class="step-link" @click="emit('navigate', 'tasks')">任务与交付 →</button></li>
    </ol>
    <p class="setup-footnote">有其他成员加入后显示已完成；智能体仅统计你登记的。</p>
  </section>
</template>
<style scoped>
.setup-guide { margin-bottom: 24px; }
.setup-heading { display: flex; gap: 20px; justify-content: space-between; align-items: start; margin-bottom: 24px; }
.setup-heading .eyebrow { margin: 0 0 8px; font-size: 11px; }
.setup-heading h2 { margin: 0; }
.setup-description { margin: 8px 0 0; color: var(--muted); font-size: 13px; line-height: 1.7; }
.setup-steps { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(165px, 100%), 1fr)); gap: 12px; margin: 0; padding: 0; list-style: none; }
.setup-steps li { display: flex; flex-direction: column; min-width: 0; border: 1px solid var(--line); border-radius: 9px; padding: 16px; background: #fbfdfd; }
.step-title { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
.step-title h3 { margin: 0; font-size: 14px; line-height: 1.5; }
.step-number { display: grid; place-items: center; flex: 0 0 23px; height: 23px; border-radius: 50%; background: #e6f2f2; color: #207b78; font-size: 11px; font-weight: 700; }
.step-status { margin-left: auto; color: #72858d; font-size: 11px; }
.step-status.done { color: #207b78; font-weight: 600; }
.step-status.error { color: #a43b3b; background: none; padding: 0; border: 0; }
.setup-steps li p { color: var(--muted); font-size: 12px; line-height: 1.7; margin: 12px 0 14px; }
.step-link { align-self: flex-start; margin: auto 0 0; padding: 0; border: 0; background: none; color: #207b78; font-size: 12px; font-weight: 600; text-align: left; }
.step-link:hover { text-decoration: underline; }
.setup-footnote { margin: 16px 0 0; color: var(--muted); font-size: 11px; line-height: 1.7; }
@media (max-width: 720px) { .setup-heading { flex-wrap: wrap; } .setup-steps { grid-template-columns: 1fr; } }
</style>
