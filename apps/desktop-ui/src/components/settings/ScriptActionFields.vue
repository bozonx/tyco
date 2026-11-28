<template>
  <div class="custom-action-fields">
    <FieldRow
      class="action-field"
      vertical
      density="compact"
      :label="t('settings.actionCommandLabel')"
      :warning="warningsOf('command')"
    >
      <ActionTemplateField
        ref="commandRef"
        multiline
        can-use-variables
        can-use-secret-variables
        :model-value="script.command"
        :placeholder="
          t('settings.actionCommandPlaceholder', { placeholder: TEXT })
        "
        @update:model-value="update('command', $event)"
      >
        <IconButton
          variant="ghost"
          size="sm"
          @click="browseScript"
          :label="t('settings.actionInsertScript')"
          icon="mdi:file-code-outline"
        />
      </ActionTemplateField>

      <template #info
        ><InfoTooltip
          :text="t('settings.actionCommandInfo', { placeholder: TEXT })"
      /></template>
    </FieldRow>

    <FieldRow
      class="action-field"
      vertical
      density="compact"
      :label="t('settings.actionWorkingDirLabel')"
    >
      <ActionTemplateField
        without-text
        can-use-variables
        :model-value="script.workingDirectory"
        :placeholder="t('settings.actionWorkingDirPlaceholder')"
        @update:model-value="update('workingDirectory', $event)"
      >
        <IconButton
          variant="ghost"
          size="sm"
          @click="browseWorkingDir"
          :label="t('settings.browseWorkingDir')"
          icon="mdi:folder-open-outline"
        />
      </ActionTemplateField>

      <template #info
        ><InfoTooltip :text="t('settings.actionWorkingDirInfo')"
      /></template>
    </FieldRow>

    <div class="action-field script-detached">
      <FieldSwitch
        :model-value="script.isDetached ?? false"
        :label="t('settings.actionDetachedLabel')"
        data-testid="script-detached"
        @update:model-value="update('isDetached', $event)"
      />
      <InfoTooltip :text="t('settings.actionDetachedInfo')" />
    </div>
  </div>
</template>
<script setup lang="ts">
import { computed, ref } from 'vue'

import { useCommandValidation } from '../../composables/use-command-validation'
import { useI18n } from '../../composables/use-i18n'
import { scriptOperationConfig } from '../../lib/commands/command-config'
import { useIpcStore } from '../../stores/ipc'
import FieldRow from '../common/FieldRow.vue'
import FieldSwitch from '../common/FieldSwitch.vue'
import IconButton from '../common/IconButton.vue'
import InfoTooltip from '../common/InfoTooltip.vue'
import ActionTemplateField from './ActionTemplateField.vue'
import type { CommandConfig } from '@tyco/shared'
import { ACTION_TEXT_PLACEHOLDER as TEXT } from '@tyco/shared'

const props = defineProps<{ command: CommandConfig }>()
const emit = defineEmits<{ update: [field: string, value: unknown] }>()
const { t } = useI18n()
const warningsOf = useCommandValidation(() => props.command)
function update(field: string, value: unknown) {
  emit('update', field, value)
}

const ipcStore = useIpcStore()
const script = computed(() => scriptOperationConfig(props.command))
const commandRef = ref<InstanceType<typeof ActionTemplateField> | null>(null)
async function browseScript() {
  const res = await ipcStore.callOrNotify('pick_script_file')
  if (typeof res.result === 'string') await commandRef.value?.insert(res.result)
}

async function browseWorkingDir() {
  const res = await ipcStore.callOrNotify('pick_directory')
  if (typeof res.result === 'string') update('workingDirectory', res.result)
}
</script>

<style scoped>
.script-detached {
  display: flex;
  align-items: center;
  gap: var(--space-xs);
}
</style>
