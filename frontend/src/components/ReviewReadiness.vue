<script setup lang="ts">
import type { ProjectModelDisclosure } from '../api/types'
import ReviewCoverageGuide from './ReviewCoverageGuide.vue'
defineProps<{ disclosure: ProjectModelDisclosure | null }>()
</script>

<template>
  <div class="record" aria-label="审核准备情况">
    <strong>审核准备情况</strong>
    <p v-if="disclosure?.project_consent">数据外发：负责人已确认。</p>
    <p v-else-if="disclosure">数据外发：尚未确认。{{ disclosure.can_consent ? '请在上方阅读告知并决定是否确认。' : '请联系项目负责人阅读告知并确认。' }}</p>
    <p v-else>数据外发状态尚未读取。</p>
    <p>审核服务：请联系管理员确认配置和额度；确认外发不代表审核服务可用。</p>
    <p>交付可以先保存。若审核因未确认外发而失败，确认后由提交人或模块负责人手动重试。</p>
    <ReviewCoverageGuide />
  </div>
</template>
