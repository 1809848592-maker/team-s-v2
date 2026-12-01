<script setup lang="ts">
</script>

<script setup lang="ts">
defineOptions({ name: 'ReviewCoverageGuide' })
</script>

<template>
  <section class="review-coverage-guide" aria-label="文件审核范围">
    <strong>文件审核范围</strong>
    <p>支持提取 DOCX、PPTX、PDF 和 Markdown 文件中的文字；实际提取结果以审核报告为准。</p>
    <p>扫描版 PDF 的图片文字不会自动识别；图片、图表和公式可能未覆盖，请另行核对。</p>
    <p>程序格式检查适用于 DOCX 和 PPTX，部分内容与最终排版仍需人工检查。</p>
  </section>
</template>

<style scoped>
.review-coverage-guide { margin-top: 14px; padding-top: 12px; border-top: 1px solid var(--line); color: var(--muted); font-size: 13px; line-height: 1.7; }
.review-coverage-guide strong { color: var(--ink); }
.review-coverage-guide p { margin: 6px 0 0; }
</style>
