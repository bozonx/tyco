<template>
  <div class="settings-stack">
    <SettingsSection>
      <FieldRow :label="t('settings.appLanguage')">
        <FieldSelect
          class="w-full"
          :model-value="userConfig.language.ui"
          :options="appLanguageOptions"
          @update:model-value="updateAppLanguage"
        />
      </FieldRow>
    </SettingsSection>

    <SettingsSection :title="t('settings.sectionAppearance')">
      <FieldRow group :label="t('settings.theme')">
        <SegmentedControl
          v-model="userConfig.appearance.theme"
          :label="t('settings.theme')"
          :options="themeOptions"
        />
      </FieldRow>
      <FieldRow
        :label="t('settings.contrast')"
        :hint="isEInkTheme ? t('settings.forcedByEInk') : undefined"
      >
        <FieldSelect
          :model-value="appearance.contrast"
          :disabled="isEInkTheme"
          :options="contrastOptions"
          @update:model-value="updateContrast"
        />
      </FieldRow>
      <FieldRow
        :label="t('settings.motion')"
        :hint="isEInkTheme ? t('settings.forcedByEInk') : undefined"
      >
        <FieldSelect
          :model-value="appearance.motion"
          :disabled="isEInkTheme"
          :options="motionOptions"
          @update:model-value="updateMotion"
        />
      </FieldRow>
      <FieldRow :label="t('settings.uiScale')" device-scoped>
        <FieldSelect
          :model-value="appearance.uiScalePercent"
          :options="uiScaleOptions"
          @update:model-value="updateUiScale"
        />
      </FieldRow>
    </SettingsSection>

    <SettingsSection :title="t('settings.sectionMainWindow')">
      <FieldRow
        :label="t('settings.startPage')"
        :info="t('settings.startPageInfo')"
      >
        <FieldSelect
          :model-value="selectedStartPage"
          :options="startPageSelectOptions"
          @update:model-value="updateStartPage"
        />
      </FieldRow>
    </SettingsSection>

    <SettingsSection
      :title="t('settings.sectionWindowInsertion')"
      device-scoped
    >
      <TextInsertionStatus />
      <FieldRow
        :label="t('settings.pasteShortcut')"
        :info="t('settings.pasteShortcutHint')"
      >
        <FieldSelect
          v-model="userConfig.windowInsertion.linux.pasteShortcut"
          :options="pasteShortcutOptions"
        />
      </FieldRow>
    </SettingsSection>

    <SettingsSection
      v-if="userConfig.isInDevelopment"
      :title="t('settings.sectionExternalControl')"
      device-scoped
    >
      <FieldRow
        :label="t('settings.externalSelection')"
        :info="t('settings.externalSelectionInfo')"
      >
        <FieldSwitch
          v-model="canAccessSelection"
          :title="t('settings.externalSelection')"
        />
      </FieldRow>
    </SettingsSection>

    <UserDataFolder />
    <StorageLocations />
    <div class="development-features-row">
      <FieldCheckbox
        v-if="userConfig.isInDevelopment"
        :model-value="true"
        :label="t('settings.developmentFeatures')"
        @update:model-value="delete userConfig.isInDevelopment"
      />
      <button
        v-else
        type="button"
        tabindex="-1"
        class="development-features-trigger"
        :aria-label="t('settings.developmentFeatures')"
        @pointerdown="preventMouseFocus"
        @click="userConfig.isInDevelopment = true"
      />
    </div>
  </div>
</template>
<script setup lang="ts">
import { computed } from 'vue'

import { useI18n } from '../../composables/use-i18n'
import { useSettingsContext } from '../../composables/use-settings-context'
import {
  startPageConfigOfOption,
  startPageOptionId,
  startPageOptions,
} from '../../lib/app/start-page'
import {
  AUTO_LANGUAGE_VALUE,
  SUPPORTED_UI_LANGUAGE_OPTIONS,
  buildLanguageOptions,
} from '../../lib/locale/language'
import { preventMouseFocus } from '../../lib/ui/focus'
import { useAiProfilesStore } from '../../stores/ai-profiles'
import FieldCheckbox from '../common/FieldCheckbox.vue'
import FieldRow from '../common/FieldRow.vue'
import FieldSelect from '../common/FieldSelect.vue'
import FieldSwitch from '../common/FieldSwitch.vue'
import SegmentedControl from '../common/SegmentedControl.vue'
import SettingsSection from './SettingsSection.vue'
import StorageLocations from './StorageLocations.vue'
import TextInsertionStatus from './TextInsertionStatus.vue'
import UserDataFolder from './UserDataFolder.vue'
import {
  type ContrastMode,
  DEFAULT_EXTERNAL_ACCESS,
  type MotionMode,
  type PasteShortcut,
  type ThemeMode,
  UI_SCALE_PRESETS,
  type UserConfig,
  isUiScale,
} from '@tyco/shared'

const { t } = useI18n()
const { draft: userConfig } = useSettingsContext()
const appearance = computed(() => userConfig.value.appearance)
const setAppearance = (patch: Partial<UserConfig['appearance']>) => {
  userConfig.value.appearance = { ...appearance.value, ...patch }
}
const isEInkTheme = computed(() => appearance.value.theme === 'eInk')
const canAccessSelection = computed({
  get: () =>
    userConfig.value.externalAccess?.canAccessSelection ??
    DEFAULT_EXTERNAL_ACCESS.canAccessSelection,
  set: (value: boolean) => {
    userConfig.value.externalAccess = {
      ...userConfig.value.externalAccess,
      canAccessSelection: value,
    }
  },
})

const themeOptions = computed<{ id: ThemeMode; name: string; icon: string }[]>(
  () => [
    { id: 'auto', name: t('theme.auto'), icon: 'mdi:theme-light-dark' },
    { id: 'light', name: t('theme.light'), icon: 'mdi:white-balance-sunny' },
    { id: 'dark', name: t('theme.dark'), icon: 'mdi:weather-night' },
    { id: 'eInk', name: t('theme.eInk'), icon: 'mdi:book-open-page-variant' },
  ]
)

const contrastOptions = computed<{ id: ContrastMode; name: string }[]>(() => [
  { id: 'auto', name: t('settings.contrastAuto') },
  { id: 'normal', name: t('settings.contrastNormal') },
  { id: 'more', name: t('settings.contrastMore') },
])

const motionOptions = computed<{ id: MotionMode; name: string }[]>(() => [
  { id: 'auto', name: t('settings.motionAuto') },
  { id: 'normal', name: t('settings.motionNormal') },
  { id: 'reduce', name: t('settings.motionReduce') },
])

/** The presets, and a scale set outside of them */
const uiScaleOptions = computed(() =>
  [...new Set<number>([...UI_SCALE_PRESETS, appearance.value.uiScalePercent])]
    .sort((a, b) => a - b)
    .map((scale) => ({ id: scale, name: `${scale}%` }))
)

const pasteShortcutOptions = computed<{ id: PasteShortcut; name: string }[]>(
  () => [
    { id: 'auto', name: t('settings.pasteShortcutAuto') },
    { id: 'Ctrl+V', name: 'Ctrl+V' },
    { id: 'Ctrl+Shift+V', name: 'Ctrl+Shift+V' },
    { id: 'Shift+Insert', name: 'Shift+Insert' },
  ]
)

const appLanguageOptions = computed(() => {
  return [
    { id: AUTO_LANGUAGE_VALUE, name: t('settings.appLanguageSystem') },
    ...buildLanguageOptions(
      [userConfig.value.language.ui],
      false,
      t,
      SUPPORTED_UI_LANGUAGE_OPTIONS
    ),
  ]
})

const aiProfilesStore = useAiProfilesStore()
const selectedStartPage = computed(() => {
  const selected = startPageOptionId(userConfig.value.mainWindow)
  return !userConfig.value.isInDevelopment &&
    selected !== 'last' &&
    selected !== 'editor' &&
    selected !== 'chat'
    ? 'editor'
    : selected
})
const startPageSelectOptions = computed(() =>
  startPageOptions({
    config: userConfig.value.mainWindow,
    labels: {
      last: t('settings.startPageLast'),
      editor: t('nav.editor'),
      chat: t('nav.aiChat'),
      dialog: t('nav.dialog'),
    },
    isDialogEnabled: Boolean(userConfig.value.dialog?.isEnabled),
    isInDevelopment: Boolean(userConfig.value.isInDevelopment),
    profiles: aiProfilesStore.profiles,
  })
)

function updateStartPage(value: string | number | undefined) {
  if (typeof value === 'string')
    userConfig.value.mainWindow = startPageConfigOfOption(value)
}

function updateAppLanguage(value: string | number | undefined) {
  if (typeof value === 'string') userConfig.value.language.ui = value
}

function updateContrast(value: string | number | undefined) {
  if (value === 'auto' || value === 'normal' || value === 'more')
    setAppearance({ contrast: value })
}

function updateMotion(value: string | number | undefined) {
  if (value === 'auto' || value === 'normal' || value === 'reduce')
    setAppearance({ motion: value })
}

function updateUiScale(value: string | number | undefined) {
  const scale = Number(value)
  if (isUiScale(scale)) {
    setAppearance({ uiScalePercent: scale })
  }
}
</script>

<style scoped>
.development-features-row {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  min-height: calc(2.25rem + 2 * var(--space-md));
}
.development-features-trigger {
  width: calc(2.25rem + 2 * var(--space-md));
  aspect-ratio: 1;
  padding: 0;
  border: 0;
  background: transparent;
}
.development-features-trigger:focus-visible {
  box-shadow: var(--app-focus-ring);
}
</style>
