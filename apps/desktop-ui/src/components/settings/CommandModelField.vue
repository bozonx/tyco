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
import {
  modelLabel,
  normalizeLlmConfig,
  taskModel,
} from '../../lib/llm/llm-config'
import FieldRow from '../common/FieldRow.vue'
import FieldSelect from '../common/FieldSelect.vue'
import type { UserConfig } from '@tyco/shared'

/** The model of an AI command; the AI command model of the settings when unset */
const props = defineProps<{ modelId?: string; userConfig?: UserConfig }>()
const emit = defineEmits<{ update: [modelId: string | undefined] }>()
const { t } = useI18n()

const modelOptions = computed(() => {
  const llm = normalizeLlmConfig(props.userConfig?.llm)
  const defaultModel = taskModel(llm, 'aiTask')
  const selected = props.modelId
  return [
    {
      id: '',
      name: t('commands.defaultModel', {
        model: defaultModel
          ? modelLabel(defaultModel)
          : t('settings.taskModelNone'),
      }),
    },
    ...llm.models.map((model) => ({ id: model.id, name: modelLabel(model) })),
    // a model gone from the settings: the command runs on the default
    ...(selected && !llm.models.some((model) => model.id === selected)
      ? [{ id: selected, name: t('commands.modelGone', { model: selected }) }]
      : []),
  ]
})
</script>
