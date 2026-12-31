<template>
  <FieldRow
    class="command-field"
    vertical
    density="compact"
    :label="t('commands.commandModel')"
  >
    <FieldSelect
      :model-value="modelId ?? ''"
      :options="modelOptions"
      @update:model-value="emit('update', ($event as string) || undefined)"
    />
  </FieldRow>
</template>
<script setup lang="ts">
import { computed } from 'vue'

import { useI18n } from '../../composables/use-i18n'
import { useSettingsVariables } from '../../composables/use-settings-variables'
import { usableModels } from '../../lib/llm/llm-catalog'
import {
  filterSelectableModels,
  modelLabel,
  normalizeLlmConfig,
  taskModel,
} from '../../lib/llm/llm-config'
import { withProviderVariables } from '../../lib/variables/command-variables'
import FieldRow from '../common/FieldRow.vue'
import FieldSelect from '../common/FieldSelect.vue'
import type { UserConfig } from '@tyco/shared'

/** The model of an AI command; the AI command model of the settings when unset */
const props = defineProps<{ modelId?: string; userConfig?: UserConfig }>()
const emit = defineEmits<{ update: [modelId: string | undefined] }>()
const { t } = useI18n()

const settingsVariables = useSettingsVariables()

const modelOptions = computed(() => {
  const llm = normalizeLlmConfig(props.userConfig?.llm)
  const usable = usableModels(withProviderVariables(llm, settingsVariables()))
  const unavailable = t('commands.modelUnavailable')
  const allOptions = usable.map(({ model, provider }) => ({
    id: model.id,
    isDeprecated: model.isDeprecated,
    name: [
      modelLabel(model),
      provider.name?.trim() || provider.id,
      ...(model.canUseTools ? [] : [t('chat.noToolCalling')]),
      ...(model.isDeprecated ? [t('settings.modelDeprecated')] : []),
    ].join(' · '),
  }))
  const defaultModel = taskModel(llm, 'aiTask')
  const defaultOption = allOptions.find(({ id }) => id === defaultModel?.id)
  const selected = props.modelId
  const options = filterSelectableModels(allOptions, selected).map(
    ({ id, name }) => ({ id, name })
  )
  const savedModel = llm.models.find(({ id }) => id === selected)
  return [
    {
      id: '',
      name: t('commands.defaultModel', {
        model:
          defaultOption?.name ??
          (defaultModel
            ? `${modelLabel(defaultModel)} · ${unavailable}`
            : t('settings.taskModelNone')),
      }),
    },
    ...options,
    ...(selected && !options.some(({ id }) => id === selected)
      ? [
          {
            id: selected,
            disabled: true,
            name: `${savedModel ? modelLabel(savedModel) : selected} · ${unavailable}`,
          },
        ]
      : []),
  ]
})
</script>
