<template>
  <div class="tool-approval" role="group" :aria-label="question">
    <div class="tool-approval-text">
      <span class="tool-approval-question">{{ question }}</span>
      <span class="tool-approval-meta">
        <Badge tone="muted">{{ sourceText }}</Badge>
        <ToolHintBadges
          v-if="request?.annotations"
          :annotations="request.annotations"
        />
        <span v-if="request?.capabilities?.length" class="tool-approval-hint">
          {{
            t('toolPermissions.pluginCapabilities', {
              capabilities: request.capabilities.join(', '),
            })
          }}
        </span>
      </span>
      <span v-if="secretDestination" class="tool-approval-secret" role="note">
        {{ secretDestination }}
      </span>
      <span
        v-if="request?.noticeKey"
        :class="isWarningNotice ? 'tool-approval-secret' : 'tool-approval-hint'"
        :role="isWarningNotice ? 'alert' : undefined"
      >
        {{ t(request.noticeKey) }}
      </span>
      <span
        v-if="request?.leakTarget || request?.coveredLeakTarget"
        class="tool-approval-hint"
      >
        {{ t('toolPermissions.leakQuestion') }}
      </span>
      <span
        v-else-if="request?.isAfterUntrustedContent"
        class="tool-approval-hint"
      >
        {{ untrustedQuestion }}
      </span>
    </div>
    <div class="tool-approval-actions">
      <Button
        v-if="canAnswerBatch"
        size="xs"
        variant="neutral"
        icon="mdi:check-all"
        @click="emit('decide', 'allow-batch')"
      >
        {{ t('chat.toolAllowBatch', { count: batchCount }) }}
      </Button>
      <Button
        size="xs"
        variant="primary"
        icon="mdi:check"
        @click="emit('decide', 'allow-once')"
      >
        {{ t('chat.toolAllow') }}
      </Button>
      <Button
        v-if="request?.canAllowSession !== false"
        size="xs"
        variant="neutral"
        icon="mdi:check-circle-outline"
        @click="emit('decide', 'allow-session')"
      >
        {{ sessionText }}
      </Button>
      <Button
        v-if="canAllowAlways"
        size="xs"
        variant="neutral"
        icon="mdi:shield-check-outline"
        @click="emit('decide', 'allow-always')"
      >
        {{ alwaysText }}
      </Button>
      <Button
        size="xs"
        variant="danger-ghost"
        icon="mdi:close"
        @click="emit('decide', 'deny')"
      >
        {{ t('chat.toolDeny') }}
      </Button>
      <Button
        v-if="canAnswerBatch"
        size="xs"
        variant="danger-ghost"
        @click="emit('decide', 'deny-batch')"
      >
        {{ t('chat.toolDenyBatch', { count: batchCount }) }}
      </Button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'

import { useI18n } from '../../composables/use-i18n'
import type { ChatToolApprovalRequest } from '../../lib/chat-tools/chat-tool-loop'
import type { ChatToolAnswer } from '../../lib/chat-tools/chat-tool-policy'
import { isReadMethod } from '../../lib/chat-tools/http-access'
import { HTTP_TOOL_NAME, httpCallOf } from '../../lib/chat-tools/http-tools'
import Badge from '../common/Badge.vue'
import Button from '../common/Button.vue'
import ToolHintBadges from '../common/ToolHintBadges.vue'

const props = withDefaults(
  defineProps<{
    /** The name the user knows the tool by */
    toolLabel: string
    /**
     * What the call asks with: its source, annotations and what it may be
     * answered
     */
    request?: ChatToolApprovalRequest
    /** The calls of the same step that wait too, this one among them */
    batchCount?: number
  }>(),
  { request: undefined, batchCount: 1 }
)
const emit = defineEmits<{ decide: [decision: ChatToolAnswer] }>()
const { t } = useI18n()

const question = computed(() =>
  t('chat.toolApprovalQuestion', { tool: props.toolLabel })
)

const SOURCE_KEYS = {
  core: 'toolPermissions.sourceCore',
  plugin: 'toolPermissions.sourcePlugin',
  mcp: 'toolPermissions.sourceMcp',
  commands: 'toolPermissions.sourceCommand',
} as const

const sourceText = computed(() => {
  const source = props.request?.source
  const kind = t(SOURCE_KEYS[source?.kind ?? 'core'])
  const label = props.request?.sourceLabel
  return label ? `${kind}: ${label}` : kind
})

/** A call answered on its own card is never answered with its step */
const canAnswerBatch = computed(
  () => props.batchCount > 1 && props.request?.canAllowBatch !== false
)

const isWarningNotice = computed(
  () => props.request?.noticeKey === 'chatTools.http.noticePlainHttpSecret'
)

const untrustedQuestion = computed(() =>
  props.request?.toolName === HTTP_TOOL_NAME
    ? t('toolPermissions.untrustedQuestionHttp')
    : t('toolPermissions.untrustedQuestion')
)

/**
 * Parsed HTTP call as fallback when `prepare_ai_http_request` produced no
 * preview
 */
const fallbackHttpCall = computed(() =>
  props.request?.toolName === HTTP_TOOL_NAME
    ? httpCallOf(props.request.input)
    : undefined
)

const httpPreview = computed(() =>
  props.request?.preview?.kind === 'http-request'
    ? props.request.preview.request
    : undefined
)

/** The HTTP origin a remembered decision covers, said on its action */
const httpOrigin = computed(
  () => httpPreview.value?.origin ?? fallbackHttpCall.value?.origin
)

const httpMethod = computed(
  () => httpPreview.value?.method ?? fallbackHttpCall.value?.method
)

/** Where the values of the secret variables of a request go, said plainly */
const secretDestination = computed(() => {
  const origin = httpOrigin.value
  const secretVariables =
    httpPreview.value?.secretVariables ??
    fallbackHttpCall.value?.secretVariables ??
    []
  return origin && secretVariables.length
    ? t('chat.toolSecretDestination', {
        variables: secretVariables.join(', '),
        origin,
      })
    : undefined
})

const sessionText = computed(() => {
  if (!httpOrigin.value) return t('chat.toolAllowSession')
  const isRead = httpMethod.value ? isReadMethod(httpMethod.value) : true
  return t(
    isRead ? 'chat.toolAllowSessionHttp' : 'chat.toolAllowSessionHttpWrite',
    { origin: httpOrigin.value }
  )
})

const canAllowAlways = computed(() => {
  const targets = props.request?.alwaysAllow
  if (!targets?.length) return false
  // HTTP "always allow" requires a successful Rust `prepare` preview
  if (targets.some((target) => target.kind === 'httpOrigin')) {
    return Boolean(httpPreview.value)
  }
  return true
})

/** Names the narrow scope of "always allow" so the user sees its boundaries */
const alwaysText = computed(() => {
  const targets = props.request?.alwaysAllow ?? []
  const httpTarget = targets.find((target) => target.kind === 'httpOrigin')
  if (httpTarget?.kind === 'httpOrigin') {
    const origin = httpPreview.value?.origin ?? httpTarget.approval.origin
    if (httpTarget.approval.access === 'read')
      return t('chat.toolAllowAlwaysOriginRead', { origin })
    if (httpTarget.approval.access === 'write')
      return t('chat.toolAllowAlwaysOriginWrite', { origin })
    return t('chat.toolAllowAlwaysOrigin', { origin })
  }
  const leakTarget = targets.find((target) => target.kind === 'leakTarget')
  if (leakTarget?.kind === 'leakTarget') {
    if (leakTarget.target.startsWith('host:')) {
      return t('chat.toolAllowAlwaysHost', { host: leakTarget.target.slice(5) })
    }
    return t('chat.toolAllowAlways')
  }
  const profileFiles = targets.find((target) => target.kind === 'profileFiles')
  if (profileFiles?.kind === 'profileFiles') {
    return t(
      profileFiles.access === 'full'
        ? 'chat.toolAllowAlwaysProfileFilesFull'
        : 'chat.toolAllowAlwaysProfileFiles'
    )
  }
  const project = targets.find((target) => target.kind === 'project')
  if (project?.kind === 'project') {
    if (project.operations.includes('delete'))
      return t(
        project.operations.length > 1
          ? 'chat.toolAllowAlwaysWriteDelete'
          : 'chat.toolAllowAlwaysDelete'
      )
    return t('chat.toolAllowAlwaysProject')
  }
  return t('chat.toolAllowAlways')
})
</script>

<style scoped>
.tool-approval {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-sm);
  padding: var(--space-sm) var(--space-md);
  border-top: 1px solid var(--app-border-subtle);
  background: var(--app-surface-raised);
}
.tool-approval-text {
  display: flex;
  flex-direction: column;
  gap: var(--space-xs);
}
.tool-approval-question {
  font-size: var(--text-caption);
  font-weight: 500;
}
.tool-approval-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-xs);
}
.tool-approval-secret {
  font-size: var(--text-caption);
  font-weight: 600;
  color: var(--color-warning, var(--app-text));
  overflow-wrap: anywhere;
}
.tool-approval-hint {
  font-size: var(--text-caption);
  color: var(--app-text-muted);
}
.tool-approval-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-xs);
}
</style>
