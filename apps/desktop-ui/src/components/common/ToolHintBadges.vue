<template>
  <Badge
    v-for="badge in badges"
    :key="badge.labelKey"
    :tone="badge.isWarning ? 'warning' : 'muted'"
  >
    {{ t(badge.labelKey) }}
  </Badge>
</template>

<script setup lang="ts">
import { computed } from 'vue'

import { useI18n } from '../../composables/use-i18n'
import { toolHintBadges } from '../../lib/chat-tools/tool-catalog-entries'
import Badge from './Badge.vue'
import type { ToolAnnotations } from '@tyco/shared'

/** What a tool may do, by its MCP annotations, as badges */
const props = defineProps<{
  annotations: ToolAnnotations
  /** Only the badges that warn */
  warningsOnly?: boolean
}>()

const { t } = useI18n()

const badges = computed(() =>
  toolHintBadges(props.annotations).filter(
    (badge) => !props.warningsOnly || badge.isWarning
  )
)
</script>
