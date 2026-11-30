<template>
  <div class="compact-transcript" :title="recentText" aria-hidden="true">
    <span dir="auto">{{ recentText }}</span>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'

const props = defineProps<{ text: string }>()
const segmenter =
  typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'word' })
    : undefined
const recentText = computed(() => {
  const text = props.text.trim()
  if (!segmenter) return text.split(/\s+/u).slice(-3).join(' ')
  const words = Array.from(segmenter.segment(text)).filter(
    (segment) => segment.isWordLike
  )
  const start = words.at(-3)?.index ?? 0
  return text.slice(start).replace(/\s+/gu, ' ')
})
</script>

<style scoped>
.compact-transcript {
  display: flex;
  flex: 1 1 10rem;
  min-width: 6rem;
  max-width: 12rem;
  justify-content: flex-end;
  overflow: hidden;
  white-space: nowrap;
  font-size: var(--text-caption);
  color: var(--app-text-muted);
}

.compact-transcript span {
  flex-shrink: 0;
}
</style>
