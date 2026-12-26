<template>
  <section class="command-group">
    <h4 class="command-group-title">{{ t('voiceCommands.title') }}</h4>
    <FieldSwitch
      :model-value="command.isVoiceEnabled"
      :label="t('voiceCommands.enabled')"
      @update:model-value="
        emit('update', voiceEnabledPatch(command, $event, operationsStore))
      "
    />
    <template v-if="command.isVoiceEnabled">
      <FieldRow
        class="command-field"
        vertical
        density="compact"
        :label="t('voiceCommands.phrases')"
        :info="t('voiceCommands.phrasesInfo')"
      >
        <FieldTextArea
          :model-value="command.phrases.join('\n')"
          :placeholder="phrasesPlaceholder"
          @update:model-value="
            emit('update', { phrases: $event ? $event.split('\n') : [] })
          "
        />
      </FieldRow>
      <InlineNotice
        v-if="parameterIssue"
        kind="warning"
        :message="
          t(
            parameterIssue === 'unspeakable-parameter'
              ? 'voiceCommands.parameterUnspeakable'
              : 'voiceCommands.parameterUnspoken'
          )
        "
      />
      <InlineNotice
        v-if="voiceConflicts.length"
        kind="warning"
        :message="`${t('voiceCommands.conflicts')}: ${voiceConflicts.join(', ')}`"
      />
    </template>
  </section>
</template>
<script setup lang="ts">
import { computed } from 'vue'

import { useI18n } from '../../composables/use-i18n'
import { usePluginVoiceCommands } from '../../composables/use-plugin-voice-commands'
import { commandLabel } from '../../lib/commands/command-runtime'
import {
  compileVoiceRoutes,
  findVoiceConflicts,
  grammarVariants,
  voiceEnabledPatch,
  voiceParameterIssue,
} from '../../lib/voice-commands/voice-resolver'
import { voiceParameters } from '../../lib/voice-commands/voice-view-presenter'
import { useDesktopStore } from '../../stores/desktop'
import { useOperationsStore } from '../../stores/operations'
import FieldRow from '../common/FieldRow.vue'
import FieldSwitch from '../common/FieldSwitch.vue'
import FieldTextArea from '../common/FieldTextArea.vue'
import InlineNotice from '../common/InlineNotice.vue'
import {
  BUILTIN_TRANSLATE_COMMAND_ID,
  type CommandConfig,
  type UserConfig,
  builtinTranslateCommand,
} from '@tyco/shared'

const props = defineProps<{ command: CommandConfig; userConfig?: UserConfig }>()
const emit = defineEmits<{ update: [patch: Partial<CommandConfig>] }>()
const { t } = useI18n()
const desktopStore = useDesktopStore()
const operationsStore = useOperationsStore()
const pluginVoiceCommands = usePluginVoiceCommands()
/** The commands spoken beside this one, the voice calls of plugins included */
const voiceCatalog = computed(() => {
  const effectiveConfig = props.userConfig ?? desktopStore.userConfig
  const userCommands = effectiveConfig.commands ?? []
  const hasBuiltinTranslate =
    effectiveConfig.translation?.isVoiceCommandEnabled !== false &&
    !userCommands.some((item) => item.id === BUILTIN_TRANSLATE_COMMAND_ID)
  return [
    ...(hasBuiltinTranslate ? [builtinTranslateCommand()] : []),
    ...userCommands.filter((item) => item.id !== props.command.id),
    ...pluginVoiceCommands(props.userConfig),
    props.command,
  ]
})
const voiceRoutes = computed(() =>
  compileVoiceRoutes(voiceCatalog.value, operationsStore, true)
)
/**
 * A command whose phrase names a parameter shows the phrases of its tool, the
 * ones it is spoken with when it has none of its own
 */
const phrasesPlaceholder = computed(() => {
  const [parameter] = voiceParameters(props.command, operationsStore)
  const key = operationsStore.get(props.command.operationId)?.voicePhrasesKey
  if (!parameter || !key) return t('voiceCommands.phrasesPlaceholder')
  return grammarVariants(
    t(key, { [parameter.name]: `{${parameter.name}}` })
  ).join('\n')
})
const parameterIssue = computed(() =>
  voiceParameterIssue(props.command, operationsStore)
)
const voiceConflicts = computed(() =>
  findVoiceConflicts(voiceRoutes.value, props.command.id).map((id) => {
    const other = voiceCatalog.value.find((item) => item.id === id)
    return other ? commandLabel(other) : id
  })
)
</script>
<style scoped>
.command-group {
  display: flex;
  flex-direction: column;
  gap: var(--space-md);
  padding-top: var(--space-md);
  border-top: 1px solid var(--app-border-subtle);
}
.command-group-title {
  margin: 0;
  font-size: var(--text-caption);
  font-weight: 600;
  color: var(--app-text-muted);
}
</style>
