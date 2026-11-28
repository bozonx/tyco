<template>
  <BaseDialog
    :open="open"
    :labelledby="titleId"
    :describedby="messageId"
    class="convert-dialog-box"
    @close="cancel"
  >
    <form class="convert-dialog" @submit.prevent="submit">
      <h3 :id="titleId" class="convert-dialog-title">
        {{
          toExternal
            ? t('settings.projectConvertToExternalTitle')
            : t('settings.projectConvertToInternalTitle')
        }}
      </h3>
      <template v-if="isBusy">
        <p :id="messageId" class="convert-dialog-message" role="status">
          {{
            t(
              isTransferring
                ? 'settings.projectConvertMoving'
                : 'settings.projectConvertToInternalTitle'
            )
          }}
        </p>
        <progress
          class="convert-dialog-progress"
          :aria-labelledby="messageId"
        />
      </template>
      <template v-else>
        <template v-if="toExternal">
          <p :id="messageId" class="convert-dialog-message">
            {{ t('settings.projectConvertToExternalMessage') }}
          </p>
          <PathDisplay
            v-if="targetPath"
            :path="targetPath"
            :can-copy="false"
            data-testid="convert-folder"
          >
            <template #actions>
              <Button
                size="sm"
                variant="ghost"
                icon="mdi:folder-edit-outline"
                data-testid="project-folder-pick"
                @click="pickFolder"
              >
                {{ t('settings.projectFolderChange') }}
              </Button>
            </template>
          </PathDisplay>
          <Button
            v-else
            size="sm"
            variant="neutral"
            icon="mdi:folder-open-outline"
            class="convert-dialog-pick"
            data-testid="project-folder-pick"
            @click="pickFolder"
          >
            {{ t('settings.projectConvertChooseFolder') }}
          </Button>
        </template>
        <p
          v-else-if="!hasSourceFolder"
          :id="messageId"
          class="convert-dialog-message"
        >
          {{ t('settings.projectConvertNoSourceFolder') }}
        </p>
        <p v-else :id="messageId" class="convert-dialog-message">
          {{ t('settings.projectConvertMoveHint') }}
        </p>

        <template v-if="isTransferring">
          <InlineNotice
            v-if="inspectError"
            kind="error"
            :message="inspectError"
          />
          <InlineNotice
            v-for="message in check.blockers"
            :key="message.key"
            kind="error"
            :message="t(message.key, message.params ?? {})"
          />
          <InlineNotice
            v-for="message in check.notices"
            :key="message.key"
            density="compact"
            :message="t(message.key, message.params ?? {})"
          />
        </template>

        <div class="convert-dialog-actions">
          <Button size="sm" variant="ghost" @click="cancel">
            {{ t('common.cancel') }}
          </Button>
          <Button
            size="sm"
            variant="primary"
            type="submit"
            :disabled="!isValid"
            data-testid="convert-confirm"
          >
            {{
              toExternal
                ? t('settings.projectConvertConfirmExternal')
                : t('settings.projectConvertConfirmInternal')
            }}
          </Button>
        </div>
      </template>
    </form>
  </BaseDialog>
</template>

<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue'

import { useI18n } from '../../composables/use-i18n'
import type { ConvertProjectOptions } from '../../lib/ai-profiles/ai-projects-model'
import { checkProjectTransfer } from '../../lib/ai-profiles/project-files'
import { describeError } from '../../lib/errors/describe-error'
import BaseDialog from '../common/BaseDialog.vue'
import Button from '../common/Button.vue'
import InlineNotice from '../common/InlineNotice.vue'
import PathDisplay from '../common/PathDisplay.vue'
import type { ProjectTransferPreview } from '@tyco/shared'

const props = defineProps<{
  open: boolean
  /** The project is internal now and becomes external */
  toExternal: boolean
  /** An external project has its folder on this device to move from */
  hasSourceFolder: boolean
  isBusy?: boolean
  selectFolder: () => Promise<string | null>
  /** What the conversion would transfer into `targetPath` */
  inspect: (targetPath?: string) => Promise<ProjectTransferPreview>
}>()

const emit = defineEmits<{
  confirm: [options: ConvertProjectOptions]
  cancel: []
}>()

const { t } = useI18n()
const titleId = useId()
const messageId = useId()

const targetPath = ref('')
const preview = ref<ProjectTransferPreview | null>(null)
const isInspecting = ref(false)
const inspectError = ref('')

/** Files move unless an external project has no folder here */
const isTransferring = computed(() => props.toExternal || props.hasSourceFolder)
const check = computed(() =>
  preview.value
    ? checkProjectTransfer(preview.value, {
        toExternal: props.toExternal,
        isTransferring: isTransferring.value,
      })
    : { blockers: [], notices: [] }
)
const isValid = computed(() => {
  if (props.isBusy) return false
  if (props.toExternal && !targetPath.value.trim()) return false
  if (!isTransferring.value) return true
  return (
    Boolean(preview.value) &&
    !isInspecting.value &&
    check.value.blockers.length === 0
  )
})

let inspectRequest = 0
async function loadPreview() {
  const request = ++inspectRequest
  isInspecting.value = true
  inspectError.value = ''
  try {
    const loaded = await props.inspect(targetPath.value.trim() || undefined)
    if (request === inspectRequest) preview.value = loaded
  } catch (error) {
    if (request === inspectRequest) {
      preview.value = null
      inspectError.value = describeError(error, t)
    }
  } finally {
    if (request === inspectRequest) isInspecting.value = false
  }
}

watch(
  () => props.open,
  (open) => {
    if (!open) return
    targetPath.value = ''
    preview.value = null
    inspectError.value = ''
    if (isTransferring.value) void loadPreview()
  }
)

async function pickFolder() {
  const picked = await props.selectFolder()
  if (!picked || !props.open || props.isBusy) return
  targetPath.value = picked
  await loadPreview()
}

function submit() {
  if (!isValid.value) return
  const isMovingIntoWorkspace = !props.toExternal && props.hasSourceFolder
  emit('confirm', {
    targetPath: props.toExternal ? targetPath.value.trim() : undefined,
    transferFiles: isMovingIntoWorkspace,
    trashSource: isMovingIntoWorkspace,
  })
}
function cancel() {
  if (!props.isBusy) emit('cancel')
}
</script>

<style scoped>
.convert-dialog-box {
  width: min(100% - 2 * var(--space-lg), 32rem);
}

.convert-dialog {
  display: flex;
  flex-direction: column;
  gap: var(--space-md);
}

.convert-dialog-title {
  margin: 0;
  color: var(--color-base-content);
  font-size: var(--text-title);
  font-weight: 600;
}

.convert-dialog-message {
  margin: 0;
  color: var(--color-base-content);
  font-size: var(--text-body);
  line-height: 1.5;
}

.convert-dialog-progress {
  width: 100%;
  accent-color: var(--color-primary);
}

.convert-dialog-pick {
  align-self: flex-start;
}

.convert-dialog-actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-sm);
}
</style>
