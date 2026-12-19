<template>
  <div class="settings-stack">
    <SettingsEditorHistorySection />
    <SettingsDialogHistorySection v-if="userConfig.isInDevelopment" />
    <SettingsChatHistorySection />

    <SettingsSection v-if="userConfig.isInDevelopment" bare>
      <template #description>
        {{ t('settings.profileChatHistoryLink') }}
        <InlineAction @click="navigate('ai-profiles')">
          {{ t('settings.aiProfilesTab') }}</InlineAction
        >.
      </template>
    </SettingsSection>
  </div>
</template>

<script setup lang="ts">
import { useI18n } from '../../composables/use-i18n'
import { useSettingsContext } from '../../composables/use-settings-context'
import InlineAction from '../common/InlineAction.vue'
import SettingsChatHistorySection from './SettingsChatHistorySection.vue'
import SettingsDialogHistorySection from './SettingsDialogHistorySection.vue'
import SettingsEditorHistorySection from './SettingsEditorHistorySection.vue'
import SettingsSection from './SettingsSection.vue'

const { t } = useI18n()
const { draft: userConfig, navigate } = useSettingsContext()
</script>
