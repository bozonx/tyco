<template>
  <FieldRow
    vertical
    density="compact"
    required
    :label="t('settings.chatPromptProfile')"
  >
    <FieldSelect
      :model-value="profileKey"
      :options="profileOptions"
      @update:model-value="setProfile"
    />
  </FieldRow>
</template>
<script setup lang="ts">
import { computed } from 'vue'

import { useI18n } from '../../composables/use-i18n'
import { workspaceOfRef } from '../../lib/ai-profiles/profile-ref'
import { workspaceLabel } from '../../lib/ai-profiles/workspace-groups'
import {
  profileCommandOperationConfigOf,
  profileCommandProfileKey,
  withProfileCommandProfile,
} from '../../lib/profile-commands/profile-command-config'
import { useAiProfilesStore } from '../../stores/ai-profiles'
import FieldRow from '../common/FieldRow.vue'
import FieldSelect from '../common/FieldSelect.vue'
import type { CommandConfig } from '@tyco/shared'

/** The profile a profile command works for */
const props = defineProps<{ command: CommandConfig }>()
const emit = defineEmits<{
  'update-config': [config: Record<string, unknown>]
}>()
const { t } = useI18n()
const aiProfiles = useAiProfilesStore()

const profileKey = computed(() =>
  profileCommandProfileKey(
    profileCommandOperationConfigOf(props.command.operationConfig)
  )
)
const profileOptions = computed(() => [
  { id: '', name: t('quickAiRequest.selectProfile') },
  ...aiProfiles.profiles.map((item) => {
    const workspace = aiProfiles.workspaces.find(
      (space) => space.workspaceId === workspaceOfRef(item.id)
    )
    return {
      id: item.id,
      name: workspace
        ? `${item.name} · ${workspaceLabel(workspace, t('settings.aiWorkspaces.main'))}`
        : item.name,
    }
  }),
  ...(profileKey.value && !aiProfiles.getProfile(profileKey.value)
    ? [{ id: profileKey.value, name: t('settings.profileNotFound') }]
    : []),
])

function setProfile(value: string | number | undefined) {
  const next = typeof value === 'string' ? value : ''
  if (next === profileKey.value) return
  emit(
    'update-config',
    withProfileCommandProfile(props.command.operationConfig, next)
  )
}
</script>
