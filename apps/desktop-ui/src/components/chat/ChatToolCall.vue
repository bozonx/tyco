<template>
  <ChatMemoryChangeCard
    v-if="isMemoryWriteDone"
    :call="call"
    :result="result"
  />
  <div v-else class="tool-call" :class="`is-${call.state}`">
    <DisclosureHeader
      :expanded="isExpanded"
      :controls="detailsId"
      :icon="call.icon || 'mdi:tools'"
      icon-size="md"
      @toggle="isExpanded = !isExpanded"
    >
      <span class="tool-call-summary">
        <span class="tool-call-name" :title="call.toolName">{{ label }}</span>
        <span
          v-for="location in locations"
          :key="location.key"
          class="tool-call-location"
          :class="`is-${location.kind}`"
          :title="location.title"
        >
          <AppIcon :icon="location.icon" size="sm" class="shrink-0" />
          {{ location.label }}
        </span>
        <span v-if="argumentsPreview" class="tool-call-args">
          {{ argumentsPreview }}
        </span>
      </span>
      <template #status>
        <span class="tool-call-status">
          <AppIcon
            :icon="stateIcon"
            size="sm"
            class="tool-call-state shrink-0"
            :class="{ 'is-running': call.state === 'pending' }"
          />
          {{ t(stateKey) }}
        </span>
      </template>
    </DisclosureHeader>
    <Button
      v-if="createdProject"
      variant="ghost"
      size="sm"
      icon="mdi:folder-outline"
      @click="openCreatedProject"
    >
      {{ createdProject.name }}
    </Button>
    <div v-if="isExpanded" :id="detailsId" class="tool-call-details selectable">
      <ChatToolChange
        v-if="isAwaitingAnswer && preview?.kind === 'file-change'"
        :change="preview"
      />
      <ChatToolHttpRequest
        v-else-if="isAwaitingAnswer && preview?.kind === 'http-request'"
        :request="preview.request"
      />
      <template v-else>
        <div class="tool-call-label">{{ t('chat.toolArguments') }}</div>
        <pre>{{ argumentsText }}</pre>
      </template>
      <template v-if="result">
        <div class="tool-call-label">
          {{ t('chat.toolResult') }}
          <span v-if="result.isTruncated" class="tool-call-note">
            · {{ t('chat.toolResultTruncated') }}
          </span>
        </div>
        <pre :class="{ 'is-error': result.isError }">{{ result.output }}</pre>
      </template>
    </div>
    <ChatToolApproval
      v-if="isAwaitingAnswer"
      :tool-label="label"
      :request="request"
      :batch-count="batchCount ?? 1"
      @decide="emit('decide', $event)"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue'

import { useI18n } from '../../composables/use-i18n'
import { splitRef } from '../../lib/ai-profiles/profile-ref'
import type { ChatToolApprovalRequest } from '../../lib/chat-tools/chat-tool-loop'
import type { ChatToolAnswer } from '../../lib/chat-tools/chat-tool-policy'
import type { ChatToolPreview } from '../../lib/chat-tools/chat-tool-registry'
import { fileLocationsOfInput } from '../../lib/chat-tools/file-location'
import { FILE_TOOL_NAMES } from '../../lib/chat-tools/file-tools'
import { CREATE_PROJECT_TOOL } from '../../lib/chat-tools/project-tools'
import { projectTab } from '../../lib/settings/settings-navigation'
import { appNavigation } from '../../navigation'
import { useAiProfilesStore } from '../../stores/ai-profiles'
import AppIcon from '../common/AppIcon.vue'
import Button from '../common/Button.vue'
import DisclosureHeader from '../common/DisclosureHeader.vue'
import ChatMemoryChangeCard from './ChatMemoryChangeCard.vue'
import ChatToolApproval from './ChatToolApproval.vue'
import ChatToolChange from './ChatToolChange.vue'
import ChatToolHttpRequest from './ChatToolHttpRequest.vue'
import type { ChatMessagePart } from '@tyco/shared'

/** How long the arguments are in the collapsed card */
const ARGUMENTS_PREVIEW_CHARACTERS = 80

const props = defineProps<{
  call: Extract<ChatMessagePart, { type: 'tool-call' }>
  result?: Extract<ChatMessagePart, { type: 'tool-result' }>
  /** The call waits for the user's answer right now */
  isAwaitingAnswer?: boolean
  /** What the waiting call would change, shown instead of its arguments */
  preview?: ChatToolPreview
  /** What the waiting call asks with */
  request?: ChatToolApprovalRequest
  /** The calls of its step that wait too, itself among them */
  batchCount?: number
}>()
const emit = defineEmits<{ decide: [decision: ChatToolAnswer] }>()
const { t } = useI18n()
const isExpanded = ref(false)
const detailsId = useId()

const MEMORY_WRITE_TOOLS = new Set([
  'memory_add',
  'memory_replace',
  'memory_rewrite',
])
const isMemoryWriteDone = computed(
  () =>
    props.call.state === 'done' && MEMORY_WRITE_TOOLS.has(props.call.toolName)
)
// the user decides on what the call does, so its arguments are in view
watch(
  () => props.isAwaitingAnswer,
  (isAwaiting) => {
    if (isAwaiting) isExpanded.value = true
  },
  { immediate: true }
)

const label = computed(
  () =>
    (props.call.labelKey && t(props.call.labelKey)) ||
    props.call.label ||
    props.call.toolName
)

const LOCATION_ICONS = {
  attachments: 'mdi:paperclip',
  profileFiles: 'mdi:briefcase-outline',
  project: 'mdi:folder-outline',
} as const

const LOCATION_KEYS = {
  attachments: {
    label: 'chat.fileLocation.attachments',
    hint: 'chat.fileLocation.attachmentsHint',
  },
  profileFiles: {
    label: 'chat.fileLocation.profileFiles',
    hint: 'chat.fileLocation.profileFilesHint',
  },
} as const

const aiProfilesStore = useAiProfilesStore()
const createdProject = computed(() => {
  if (
    props.call.toolName !== CREATE_PROJECT_TOOL.name ||
    props.call.state !== 'done' ||
    !props.result ||
    props.result.isError
  )
    return undefined
  try {
    const output: unknown = JSON.parse(props.result.output)
    if (
      output &&
      typeof output === 'object' &&
      'id' in output &&
      typeof output.id === 'string'
    )
      return aiProfilesStore.getProject(output.id)
  } catch {
    // The result may have been clipped to the conversation's output budget.
  }
  return undefined
})

function openCreatedProject() {
  if (createdProject.value)
    void appNavigation.goToConfig(projectTab(createdProject.value.id))
}

/**
 * Where a file tool call works: the chat's files, the profile files or a
 * project
 */
const locations = computed(() => {
  if (!FILE_TOOL_NAMES.has(props.call.toolName)) return []
  return fileLocationsOfInput(props.call.input).map((location) => {
    if (location.kind !== 'project')
      return {
        key: location.kind,
        kind: location.kind,
        icon: LOCATION_ICONS[location.kind],
        label: t(LOCATION_KEYS[location.kind].label),
        title: t(LOCATION_KEYS[location.kind].hint),
      }
    const projectName =
      aiProfilesStore.projects.find(
        (project) =>
          project.id === location.projectId ||
          splitRef(project.id).id === location.projectId
      )?.name ?? location.projectId
    return {
      key: `project:${location.projectId}`,
      kind: location.kind,
      icon: LOCATION_ICONS.project,
      label: projectName,
      title: t('chat.fileLocation.projectHint', { name: projectName }),
    }
  })
})

const STATE_ICONS = {
  pending: 'mdi:progress-clock',
  'awaiting-approval': 'mdi:shield-alert-outline',
  denied: 'mdi:cancel',
  done: 'mdi:check-circle-outline',
  error: 'mdi:alert-circle-outline',
} as const

const STATE_KEYS = {
  pending: 'chat.toolState.pending',
  'awaiting-approval': 'chat.toolState.awaitingApproval',
  denied: 'chat.toolState.denied',
  done: 'chat.toolState.done',
  error: 'chat.toolState.error',
} as const

const stateIcon = computed(() => STATE_ICONS[props.call.state])
const stateKey = computed(() => STATE_KEYS[props.call.state])

const argumentsText = computed(() =>
  JSON.stringify(props.call.input ?? {}, null, 2)
)
const argumentsPreview = computed(() => {
  const text = JSON.stringify(props.call.input ?? {})
  if (text === '{}') return ''
  return text.length > ARGUMENTS_PREVIEW_CHARACTERS
    ? `${text.slice(0, ARGUMENTS_PREVIEW_CHARACTERS)}…`
    : text
})
</script>

<style scoped>
.tool-call {
  --disclosure-padding: var(--space-xs) var(--space-md);
  --disclosure-background: transparent;
  --disclosure-hover-background: var(--app-hover);
  overflow: hidden;
  margin: var(--space-xs) 0;
  border: 1px solid var(--app-border-subtle);
  border-radius: var(--radius-md);
  font-size: var(--text-caption);
}
.tool-call.is-awaiting-approval {
  border-color: var(--color-warning);
}
.tool-call-summary {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  min-width: 0;
}
.tool-call-name {
  font-weight: 500;
}
.tool-call-location {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  gap: 2px;
  max-width: 12rem;
  overflow: hidden;
  padding: 0 var(--space-xs);
  border-radius: var(--radius-sm);
  background: var(--app-surface-raised);
  color: var(--app-text-muted);
  white-space: nowrap;
  text-overflow: ellipsis;
}
.tool-call-args {
  overflow: hidden;
  min-width: 0;
  flex: 1;
  color: var(--app-text-muted);
  font-family: var(--font-mono, monospace);
  white-space: nowrap;
  text-overflow: ellipsis;
}
.tool-call-status {
  display: inline-flex;
  align-items: center;
  gap: var(--space-xs);
  margin-left: auto;
  color: var(--app-text-faint);
  white-space: nowrap;
}
.tool-call.is-done .tool-call-state {
  color: var(--color-success);
}
.tool-call.is-error .tool-call-state,
.tool-call.is-denied .tool-call-state {
  color: var(--color-error);
}
.tool-call.is-awaiting-approval .tool-call-state {
  color: var(--color-warning);
}
.tool-call-state.is-running {
  animation: tool-call-pulse 1.2s ease-in-out infinite;
}
@keyframes tool-call-pulse {
  50% {
    opacity: 0.4;
  }
}
@media (prefers-reduced-motion: reduce) {
  .tool-call-state.is-running {
    animation: none;
  }
}
.tool-call-details {
  padding: var(--space-xs) var(--space-md) var(--space-sm);
  border-top: 1px solid var(--app-border-subtle);
}
.tool-call-label {
  margin: var(--space-xs) 0 2px;
  color: var(--app-text-muted);
}
.tool-call-note {
  color: var(--app-text-faint);
}
.tool-call-details pre {
  overflow: auto;
  overscroll-behavior: contain;
  max-height: 16rem;
  margin: 0;
  padding: var(--space-xs) var(--space-sm);
  border-radius: var(--radius-sm);
  background: var(--app-surface-raised);
  font-size: var(--text-caption);
  white-space: pre-wrap;
  word-break: break-word;
}
.tool-call-details pre.is-error {
  color: var(--color-error);
}
</style>
