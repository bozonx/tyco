<template>
  <div class="test-run">
    <p v-if="runsOtherCommands" class="test-run-status is-warning">
      {{ t('commands.testRunsAllowedCommands') }}
    </p>
    <FieldTextArea
      v-if="takesText"
      class="test-run-text"
      :model-value="text"
      :placeholder="t('commands.testTextPlaceholder')"
      @update:model-value="text = $event"
    />
    <div class="test-run-actions">
      <Button
        variant="primary"
        v-if="!isRunning"
        size="sm"
        icon="mdi:play"
        :disabled="hasIssues"
        @click="run"
      >
        {{ t('commands.testRun') }}
      </Button>
      <Button v-else size="sm" icon="mdi:stop" @click="stop">
        {{ t('commands.testStop') }}
      </Button>
      <span v-if="isRunning" class="test-run-status">
        <span
          class="loading loading-spinner loading-xs text-primary"
          aria-hidden="true"
        />
        {{ t('commands.testRunning') }}
      </span>
      <span v-else-if="hasIssues" class="test-run-status">
        {{ t('commands.testFixIssues') }}
      </span>
    </div>

    <template v-if="result?.kind === 'script'">
      <p v-if="result.result.detached" class="test-run-status is-success">
        {{ t('commands.testDetachedStarted') }}
      </p>
      <template v-else>
        <p
          class="test-run-status"
          :class="result.result.success ? 'is-success' : 'is-error'"
        >
          {{
            result.result.exitCode === null
              ? t('commands.testNoExitCode')
              : t('commands.testExitCode', { code: result.result.exitCode })
          }}
        </p>
        <div class="test-run-stream">
          <span class="test-run-stream-label">stdout</span>
          <pre class="test-run-output">{{ result.result.stdout || '—' }}</pre>
        </div>
        <div v-if="result.result.stderr" class="test-run-stream">
          <span class="test-run-stream-label">stderr</span>
          <pre class="test-run-output is-error">{{ result.result.stderr }}</pre>
        </div>
      </template>
    </template>
    <div v-else-if="result?.kind === 'output'" class="test-run-stream">
      <span class="test-run-stream-label">{{ t('commands.testOutput') }}</span>
      <pre class="test-run-output">{{ result.output || '—' }}</pre>
    </div>
    <p v-else-if="result?.kind === 'error'" class="test-run-status is-error">
      {{ errorText }}
    </p>
    <p v-else-if="result?.kind === 'cancelled'" class="test-run-status">
      {{ t('commands.testCancelled') }}
    </p>
  </div>
</template>

<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'

import { useI18n } from '../../composables/use-i18n'
import {
  AI_COMMAND_OPERATION_ID,
  aiCommandOperationConfigOf,
} from '../../lib/ai-commands/ai-command-config'
import {
  commandTakesText,
  validateCommand,
} from '../../lib/commands/command-runtime'
import {
  type CommandTestResult,
  runCommandTest,
} from '../../lib/commands/command-test-run'
import { createScriptActionClient } from '../../lib/custom-actions/script-action-client'
import {
  PROFILE_COMMAND_OPERATION_ID,
  profileCommandOperationConfigOf,
} from '../../lib/profile-commands/profile-command-config'
import { useDesktopStore } from '../../stores/desktop'
import { useIpcStore } from '../../stores/ipc'
import { useOperationsStore } from '../../stores/operations'
import { useSettingsSessionStore } from '../../stores/settings-session'
import Button from '../common/Button.vue'
import FieldTextArea from '../common/FieldTextArea.vue'
import { type CommandConfig, commandTakesSelection } from '@tyco/shared'

/**
 * Runs a script, a webhook or an AI command from its editor and shows what came
 * out
 */
const props = defineProps<{ command: CommandConfig }>()

const { t } = useI18n()
const ipcStore = useIpcStore()
const desktopStore = useDesktopStore()
const settingsSession = useSettingsSessionStore()
const operationsStore = useOperationsStore()

const text = ref('')
const result = ref<CommandTestResult | null>(null)
const isRunning = ref(false)
let controller: AbortController | null = null

/** The test text goes to `{{TEXT}}`, and to `{{SELECTION}}` as well */
const takesText = computed(
  () =>
    commandTakesText(props.command, operationsStore) ||
    commandTakesSelection(props.command)
)
/**
 * An AI command runs the commands it may call for real in a test too: a script
 * runs, a webhook is sent
 */
const runsOtherCommands = computed(() => {
  if (props.command.operationId === AI_COMMAND_OPERATION_ID) {
    const config = aiCommandOperationConfigOf(props.command.operationConfig)
    return config.tools.some((ref) => ref.sourceKind === 'commands')
  }
  if (props.command.operationId === PROFILE_COMMAND_OPERATION_ID) {
    const config = profileCommandOperationConfigOf(
      props.command.operationConfig
    )
    return config.tools.some((ref) => ref.sourceKind === 'commands')
  }
  return false
})
/** A name or a warning alone does not keep the command from running */
const hasIssues = computed(() =>
  validateCommand(props.command, operationsStore).some(
    (issue) => issue.field !== 'name' && !issue.isWarning
  )
)

const errorText = computed(() => {
  if (result.value?.kind !== 'error') return ''
  const { messageKey, message } = result.value
  return [messageKey ? t(messageKey) : '', message].filter(Boolean).join(': ')
})

async function run() {
  controller?.abort()
  const current = new AbortController()
  controller = current
  isRunning.value = true
  result.value = null
  try {
    const testResult = await runCommandTest(
      props.command,
      text.value,
      operationsStore,
      {
        ...createScriptActionClient(ipcStore.call),
        newRunId: () => `command-test-${crypto.randomUUID()}`,
        saveCommand: async (commandId) => {
          await settingsSession.persist()
          if (!settingsSession.isSaved()) return undefined
          return desktopStore.userConfig.commands.find(
            (command) => command.id === commandId
          )
        },
      },
      current.signal
    )
    if (controller === current) {
      result.value = testResult
    }
  } finally {
    if (controller === current) {
      controller = null
      isRunning.value = false
    }
  }
}

function stop() {
  controller?.abort()
}

// a result of another configuration would mislead: any setting of the
// command, e.g. its pre-transformation or platforms, may change it
watch(
  () => props.command,
  () => {
    if (isRunning.value) stop()
    result.value = null
  },
  { deep: true }
)

onUnmounted(stop)
</script>

<style scoped>
.test-run {
  display: flex;
  flex-direction: column;
  gap: var(--space-sm, 0.5rem);
}

.test-run-text {
  min-height: 4.5rem;
}

.test-run-actions {
  display: flex;
  align-items: center;
  gap: var(--space-sm, 0.5rem);
}

.test-run-status {
  display: inline-flex;
  align-items: center;
  gap: var(--space-xs, 0.25rem);
  font-size: var(--text-caption);
  color: var(--app-text-muted);
}

.test-run-status.is-success {
  color: var(--color-success);
}

.test-run-status.is-warning {
  color: var(--color-warning);
}

.test-run-status.is-error {
  color: var(--color-error);
}

.test-run-stream {
  display: flex;
  flex-direction: column;
  gap: var(--space-xs, 0.25rem);
}

.test-run-stream-label {
  font-size: var(--text-micro);
  font-weight: 600;
  text-transform: uppercase;
  color: var(--app-text-faint);
}

.test-run-output {
  max-height: 12rem;
  margin: 0;
  padding: var(--space-xs, 0.25rem) var(--space-sm, 0.5rem);
  overflow: auto;
  overscroll-behavior: contain;
  border: 1px solid var(--app-border);
  border-radius: var(--radius-sm);
  background-color: var(--app-surface-sunken);
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: var(--text-caption);
  white-space: pre-wrap;
  word-break: break-word;
}

.test-run-output.is-error {
  color: var(--color-error);
}
</style>
