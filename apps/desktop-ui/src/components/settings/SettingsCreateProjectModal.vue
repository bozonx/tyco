<template>
  <SettingsCreateEntityModal
    :open="open"
    :title="t('settings.newProject')"
    :label="t('settings.projectName')"
    :confirm-text="t('settings.createProject')"
    :is-submitting="isCreatingProject"
    :can-submit="!newProjectIsExternal || Boolean(newProjectPath)"
    @submit="handleCreateProject"
    @close="open = false"
  >
    <FieldRow
      vertical
      :separator="false"
      :label="t('settings.projectType')"
      :info="t('settings.projectTypeHint')"
    >
      <SegmentedControl
        size="sm"
        :label="t('settings.projectType')"
        :model-value="newProjectIsExternal ? 'external' : 'internal'"
        :options="projectTypeOptions"
        @update:model-value="newProjectIsExternal = $event === 'external'"
      />
    </FieldRow>
    <SettingsProjectFolderField
      v-if="newProjectIsExternal"
      :path="newProjectPath"
      :disabled="isCreatingProject"
      @pick="pickNewProjectFolder"
    />
    <slot />
  </SettingsCreateEntityModal>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'

import { useBusyAction } from '../../composables/use-busy-action'
import { useI18n } from '../../composables/use-i18n'
import useToast from '../../composables/use-toast'
import type { ProjectForm } from '../../lib/ai-profiles/ai-projects-model'
import { useAiProfilesStore } from '../../stores/ai-profiles'
import FieldRow from '../common/FieldRow.vue'
import SegmentedControl from '../common/SegmentedControl.vue'
import SettingsCreateEntityModal from './SettingsCreateEntityModal.vue'
import SettingsProjectFolderField from './SettingsProjectFolderField.vue'
import type { AiProject } from '@tyco/shared'

const props = defineProps<{
  create: (data: ProjectForm) => Promise<AiProject>
}>()
const open = defineModel<boolean>('open', { required: true })
const emit = defineEmits<{ created: [project: AiProject] }>()
const { t } = useI18n()
const { toastError } = useToast()
const aiProfilesStore = useAiProfilesStore()

const { isBusy: isCreatingProject, run: runCreatingProject } = useBusyAction()
const newProjectIsExternal = ref(false)
const newProjectPath = ref('')
const projectTypeOptions = computed(() => [
  { id: 'internal', name: t('settings.projectTypeInternal') },
  { id: 'external', name: t('settings.projectTypeExternal') },
])

watch(open, (value) => {
  if (!value) return
  newProjectIsExternal.value = false
  newProjectPath.value = ''
})

async function pickNewProjectFolder() {
  try {
    const picked = await aiProfilesStore.pickFolder()
    if (picked) newProjectPath.value = picked
  } catch (error) {
    toastError(error)
  }
}

async function handleCreateProject(name: string) {
  await runCreatingProject(async () => {
    const created = await props.create({
      name,
      isExternal: newProjectIsExternal.value,
      targetPath: newProjectIsExternal.value ? newProjectPath.value : undefined,
    })
    open.value = false
    emit('created', created)
  })
}
</script>
