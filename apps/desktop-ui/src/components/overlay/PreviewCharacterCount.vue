<template>
  <div class="preview-character-count">
    <Badge>{{ t('common.charsCount', { count: text.length }) }}</Badge>
  </div>
</template>

<script setup lang="ts">
import { useI18n } from '../../composables/use-i18n'
import Badge from '../common/Badge.vue'

defineProps<{ text: string }>()
const { t } = useI18n()
</script>

<style scoped>
.preview-character-count {
  display: flex;
  justify-content: flex-end;
  flex-shrink: 0;
  padding: var(--space-2xs) var(--space-sm);
}
</style>
