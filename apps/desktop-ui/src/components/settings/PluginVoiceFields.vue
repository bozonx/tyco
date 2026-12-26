<template>
  <section v-if="voiceTools.length" class="plugin-voice">
    <h4 class="plugin-voice-title">{{ t('voiceCommands.title') }}</h4>
    <div
      v-for="item in voiceTools"
      :key="item.tool.id"
      class="plugin-voice-item"
    >
      <FieldSwitch
        :model-value="item.config.isEnabled"
        :label="
          voiceTools.length > 1
            ? `${t('voiceCommands.enabled')}: ${toolLabel(item.tool)}`
            : t('voiceCommands.enabled')
        "
        @update:model-value="update(item.tool, { isEnabled: $event })"
      />
      <template v-if="item.config.isEnabled">
        <FieldRow
          vertical
          density="compact"
          :label="t('voiceCommands.phrases')"
          :info="t('voiceCommands.pluginPhrasesInfo')"
        >
          <FieldTextArea
            :model-value="item.config.phrases.join('\n')"
            :placeholder="defaultPhrases(item.tool)"
            @update:model-value="
              update(item.tool, { phrases: $event ? $event.split('\n') : [] })
            "
          />
        </FieldRow>
        <InlineNotice
          v-if="item.conflicts.length"
          kind="warning"
          :message="`${t('voiceCommands.conflicts')}: ${item.conflicts.join(', ')}`"
        />
      </template>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'

import { useI18n } from '../../composables/use-i18n'
import { usePluginVoiceCommands } from '../../composables/use-plugin-voice-commands'
import { useSettingsContext } from '../../composables/use-settings-context'
import { commandLabel } from '../../lib/commands/command-runtime'
import type { RegisteredOperation } from '../../lib/operations/operation-types'
import {
  hasPluginVoice,
  pluginOperationLocalId,
  pluginVoiceCommandId,
  pluginVoiceConfig,
} from '../../lib/voice-commands/plugin-voice-commands'
import {
  compileVoiceRoutes,
  findVoiceConflicts,
  grammarVariants,
} from '../../lib/voice-commands/voice-resolver'
import { useOperationsStore } from '../../stores/operations'
import FieldRow from '../common/FieldRow.vue'
import FieldSwitch from '../common/FieldSwitch.vue'
import FieldTextArea from '../common/FieldTextArea.vue'
import InlineNotice from '../common/InlineNotice.vue'
import {
  BUILTIN_TRANSLATE_COMMAND_ID,
  type PluginVoiceConfig,
  builtinTranslateCommand,
} from '@tyco/shared'

const props = defineProps<{ pluginId: string }>()

const { t } = useI18n()
const { draft, operations } = useSettingsContext()
const operationsStore = useOperationsStore()
const pluginVoiceCommands = usePluginVoiceCommands()

const toolLabel = (tool: RegisteredOperation) =>
  tool.labelKey ? t(tool.labelKey) : (tool.label ?? tool.id)

/** The phrases of the operation in the UI language, shown while none is set */
const defaultPhrases = (tool: RegisteredOperation) =>
  tool.voicePhrasesKey
    ? grammarVariants(t(tool.voicePhrasesKey)).join('\n')
    : ''

const catalog = computed(() => [
  ...(draft.value.translation?.isVoiceCommandEnabled !== false &&
  !draft.value.commands.some((item) => item.id === BUILTIN_TRANSLATE_COMMAND_ID)
    ? [builtinTranslateCommand()]
    : []),
  ...draft.value.commands,
  ...pluginVoiceCommands(draft.value),
])
/** Everything spoken by voice with the draft settings */
const voiceRoutes = computed(() =>
  compileVoiceRoutes(catalog.value, operationsStore, true)
)

/** The operations of the plugin called by voice without a command */
const voiceTools = computed(() =>
  operationsStore
    .list()
    .filter(
      (tool) =>
        hasPluginVoice(tool) &&
        tool.owner.kind === 'plugin' &&
        tool.owner.pluginId === props.pluginId
    )
    .map((tool) => ({
      tool,
      config: pluginVoiceConfig(draft.value.plugins, tool),
      conflicts: findVoiceConflicts(
        voiceRoutes.value,
        pluginVoiceCommandId(tool.id)
      ).map((id) => {
        const other = catalog.value.find((item) => item.id === id)
        return other ? commandLabel(other) : id
      }),
    }))
)

const update = (tool: RegisteredOperation, patch: Partial<PluginVoiceConfig>) =>
  operations.updatePluginVoice(
    props.pluginId,
    pluginOperationLocalId(tool),
    patch
  )
</script>

<style scoped>
.plugin-voice {
  display: flex;
  flex-direction: column;
  gap: var(--space-md);
  padding: var(--space-lg);
  border-top: 1px solid var(--app-border-subtle);
}

.plugin-voice-item {
  display: flex;
  flex-direction: column;
  gap: var(--space-md);
}

.plugin-voice-title {
  margin: 0;
  font-size: var(--text-caption);
  font-weight: 600;
  color: var(--app-text-muted);
}
</style>
