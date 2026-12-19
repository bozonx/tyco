<template>
  <div class="history-page">
    <HistoryList
      :items="editorItems"
      :selected-id="selectedId"
      :search-query="searchQuery"
      :open-title="t('history.placeIntoEditor')"
      :actions="editorActions"
      :original-actions="originalActions"
      :empty-hint="t('history.emptyHint')"
      :is-filtered="isFiltered"
      :is-loading="isEditorHistoryLoading"
      @open="toEditor"
      @action="onEditorAction"
    >
      <template #search>
        <div class="history-search">
          <SearchInput
            ref="searchInput"
            v-model="searchQuery"
            :placeholder="t('input.historySearchPlaceholder')"
          />
          <div
            v-if="filterOptions.length > 1 || canFilterByProfile"
            class="history-filters"
          >
            <SegmentedControl
              v-if="filterOptions.length > 1"
              v-model="filter"
              size="sm"
              :label="t('history.filterLabel')"
              :options="filterOptions"
            />
            <FieldSelect
              v-if="canFilterByProfile"
              v-model="profileFilter"
              size="sm"
              class="history-profile-select"
              :aria-label="t('history.profileFilterLabel')"
              :title="t('history.profileFilterLabel')"
              :options="profileOptions"
            />
          </div>
        </div>
      </template>

      <template #notice>
        <InlineNotice
          v-if="hasEditorLoadError"
          class="history-notice is-error"
          kind="error"
          announcement="assertive"
          icon="mdi:alert-circle-outline"
          :message="t('history.loadFailed')"
          appearance="sunken"
          density="compact"
        >
          <Button
            size="xs"
            variant="ghost"
            icon="mdi:reload"
            @click="loadEditorHistory"
          >
            {{ t('history.retry') }}
          </Button>
        </InlineNotice>
        <InlineNotice
          v-if="removedItem"
          class="history-notice"
          kind="info"
          announcement="polite"
          icon="mdi:trash-can-outline"
          :message="t('history.itemRemoved')"
          appearance="sunken"
          density="compact"
        >
          <Button size="xs" variant="ghost" icon="mdi:undo" @click="undoRemove">
            {{ t('history.undo') }}
          </Button>
        </InlineNotice>
        <InlineNotice
          v-if="isEditorHistoryInSessionMode"
          class="history-notice"
          kind="info"
          announcement="polite"
          icon="mdi:information-outline"
          :message="t('history.sessionOnly')"
          appearance="sunken"
          density="compact"
        />
      </template>
    </HistoryList>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'

import Button from '../components/common/Button.vue'
import FieldSelect from '../components/common/FieldSelect.vue'
import InlineNotice from '../components/common/InlineNotice.vue'
import SearchInput from '../components/common/SearchInput.vue'
import SegmentedControl from '../components/common/SegmentedControl.vue'
import HistoryList, {
  type HistoryListAction,
  type HistoryListItem,
} from '../components/history/HistoryList.vue'
import { useCopyText } from '../composables/use-copy-text'
import { useEditorHistoryChanges } from '../composables/use-editor-history-changes'
import { useEditorNavigation } from '../composables/use-editor-navigation'
import { useI18n } from '../composables/use-i18n'
import useToast from '../composables/use-toast'
import {
  getEditorHistoryNote,
  getEditorHistoryView,
} from '../lib/history/editor-history-meta'
import { isEditorHistoryInSession } from '../lib/history/editor-history-storage'
import {
  ALL_HISTORY_PROFILES,
  DEFAULT_HISTORY_FILTER,
  type HistoryFilter,
  type HistoryProfileFilter,
  NO_HISTORY_PROFILE,
  availableHistoryFilters,
  filterEditorHistory,
  filterHistoryByProfile,
  historyFilterOfOrigin,
} from '../lib/history/history-filter'
import { createRemovalUndo } from '../lib/history/removal-undo'
import { clientLogger } from '../lib/logger'
import { pluginMessageKey } from '../lib/plugins/plugin-resources'
import { useAiProfilesStore } from '../stores/ai-profiles'
import { useDesktopStore } from '../stores/desktop'
import { useHistoryStore } from '../stores/history'
import { useIpcStore } from '../stores/ipc'
import { usePluginRuntimeStore } from '../stores/plugin-runtime'
import { useQuietRunStore } from '../stores/quiet-run'
import type { EditorHistoryItem } from '@tyco/shared'

const { toastKey } = useToast()
const { t, te } = useI18n()
const historyStore = useHistoryStore()
const aiProfilesStore = useAiProfilesStore()
const pluginRuntime = usePluginRuntimeStore()
const ipcStore = useIpcStore()
const quietRun = useQuietRunStore()
const selectedId = ref<string>()
const desktopStore = useDesktopStore()
// the text is already in the history and the window stays open
const copyText = useCopyText({ saveOutput: false })
const editorNavigation = useEditorNavigation()

const removal = createRemovalUndo<EditorHistoryItem>({
  remove: historyStore.removeFromEditorHistory,
  restore: historyStore.restoreEditorItem,
  clear: historyStore.clearEditorHistory,
  reportError: (error) => {
    clientLogger.warn(
      `An editor history operation failed: ${String(error)}`,
      'history'
    )
    toastKey('history.operationFailed', 'error')
  },
})
const removedItem = removal.removed
const undoRemove = removal.undo
const hasEditorLoadError = ref(false)
const isEditorHistoryLoading = computed(
  () => !historyStore.isEditorHistoryLoaded && !hasEditorLoadError.value
)

const isEditorHistoryInSessionMode = computed(() =>
  isEditorHistoryInSession(desktopStore.userConfig)
)

const searchQuery = ref<string>('')
const searchInput = ref<HTMLInputElement | null>(null)

const FILTER_LABELS: Record<HistoryFilter, string> = {
  all: 'history.filterAll',
  input: 'history.filterInput',
  textProcessing: 'history.filterTextProcessing',
  commands: 'history.filterCommands',
  plugins: 'history.filterPlugins',
  problems: 'history.filterProblems',
}
const availableFilters = computed(() =>
  availableHistoryFilters(historyStore.editorHistory)
)
const filterOptions = computed(() =>
  availableFilters.value.map((id) => ({
    id,
    name: t(FILTER_LABELS[id]),
    ...(id === 'problems' && { title: t('history.filterProblemsHint') }),
  }))
)

const requestedFilter = ref<HistoryFilter>(DEFAULT_HISTORY_FILTER)
const filter = computed({
  get: () =>
    availableFilters.value.includes(requestedFilter.value)
      ? requestedFilter.value
      : DEFAULT_HISTORY_FILTER,
  set: (value: HistoryFilter) => {
    requestedFilter.value = value
  },
})
// A filter requested by an activation may arrive with the next history load.
watch(availableFilters, (next, previous) => {
  if (
    previous.includes(requestedFilter.value) &&
    !next.includes(requestedFilter.value)
  ) {
    requestedFilter.value = DEFAULT_HISTORY_FILTER
  }
})
const isFiltered = computed(() => filter.value !== DEFAULT_HISTORY_FILTER)
// an activation may open the history filtered, e.g. from the quick input
watch(
  () =>
    desktopStore.desktopState.mode === 'history'
      ? desktopStore.desktopState.activationId
      : undefined,
  (activationId) => {
    if (activationId === undefined) return
    filter.value = historyFilterOfOrigin(
      desktopStore.desktopState.historyOrigin
    )
  },
  { immediate: true }
)

const profileFilter = ref<HistoryProfileFilter>(ALL_HISTORY_PROFILES)
const profileNames = computed(
  () =>
    new Map(
      aiProfilesStore.profiles.map((profile) => [profile.id, profile.name])
    )
)
// "all" and "without a profile" alone choose nothing: shown with profiles only
const profileOptions = computed(() => [
  { id: ALL_HISTORY_PROFILES, name: t('history.allProfiles') },
  { id: NO_HISTORY_PROFILE, name: t('history.noProfile') },
  ...aiProfilesStore.profiles.map(({ id, name }) => ({ id, name })),
])
const canFilterByProfile = computed(
  () =>
    desktopStore.userConfig.isInDevelopment && profileOptions.value.length > 2
)
// a profile deleted while chosen leaves nothing to show
watch(profileNames, (names) => {
  if (
    profileFilter.value !== ALL_HISTORY_PROFILES &&
    profileFilter.value !== NO_HISTORY_PROFILE &&
    !names.has(profileFilter.value)
  )
    profileFilter.value = ALL_HISTORY_PROFILES
})

/** Names the plugin as its settings card does; its id once it is gone */
const pluginName = (pluginId: string): string => {
  const plugin = pluginRuntime.pluginFactories
    .map((factory) => factory())
    .find((definition) => definition.id === pluginId)
  if (!plugin) return pluginId
  const labelKey =
    plugin.labelKey && pluginMessageKey(pluginId, plugin.labelKey)
  if (labelKey && te(labelKey)) return t(labelKey)
  return plugin.label || pluginId
}

const historyItemsById = computed(
  () => new Map(historyStore.editorHistory.map((item) => [item.id, item]))
)

const editorItems = computed<HistoryListItem[]>(() =>
  filterHistoryByProfile(
    filterEditorHistory(historyStore.editorHistory, filter.value),
    desktopStore.userConfig.isInDevelopment
      ? profileFilter.value
      : ALL_HISTORY_PROFILES
  ).map((item) => {
    const view = getEditorHistoryView(item)
    const source = t(view.labelKey)
    const rawDetail =
      item.origin === 'plugin' && item.pluginId
        ? pluginName(item.pluginId)
        : item.commandName || item.instruction?.text?.trim()
    const detail =
      rawDetail && rawDetail.length > 60
        ? `${rawDetail.slice(0, 60)}…`
        : rawDetail
    const label = detail ? `${source} · ${detail}` : source
    const note = getEditorHistoryNote(item)
    const profileName =
      desktopStore.userConfig.isInDevelopment && item.profileId
        ? profileNames.value.get(item.profileId)
        : undefined

    return {
      id: item.id,
      value: view.text,
      meta: {
        icon: view.icon,
        label,
        note: note ? t(note.labelKey) : undefined,
        noteTone: note?.tone,
        noteIcon: note?.icon,
        noteDetail: note?.detail,
      },
      original: view.original && {
        label: t(view.original.labelKey),
        text: view.original.text,
      },
      // found by what it was and where it came from, not only by its text
      searchText: [
        label,
        note && t(note.labelKey),
        note?.detail,
        item.instruction?.text,
        profileName,
      ]
        .filter(Boolean)
        .join('\n'),
      time: item.createdAt,
    }
  })
)

const editorActions = computed<HistoryListAction[]>(() => [
  {
    id: 'openChat',
    icon: 'mdi:chat-outline',
    title: t('history.openInChat'),
    isVisible: (item) => {
      const entry = historyItemsById.value.get(item.id)
      return Boolean(
        entry?.chatId &&
        (!entry.profileId || desktopStore.userConfig.isInDevelopment)
      )
    },
  },
  {
    id: 'toEditor',
    icon: 'mdi:pencil-outline',
    title: t('history.placeIntoEditor'),
  },
  { id: 'copy', icon: 'mdi:content-copy', title: t('action.copy') },
  {
    id: 'remove',
    icon: 'mdi:trash-can-outline',
    title: t('history.removeItem'),
  },
])

const originalActions = computed<HistoryListAction[]>(() => [
  {
    id: 'originalToEditor',
    icon: 'mdi:pencil-outline',
    title: t('history.originalToEditor'),
  },
  {
    id: 'copyOriginal',
    icon: 'mdi:content-copy',
    title: t('history.copyOriginal'),
  },
])

onMounted(() => {
  searchInput.value?.focus()
  void loadEditorHistory()
})

onUnmounted(() => {
  void removal.dispose()
})

const loadEditorHistory = async () => {
  try {
    await historyStore.loadEditorHistory()
    hasEditorLoadError.value = false
  } catch (error) {
    clientLogger.warn(
      `Could not load the editor history: ${String(error)}`,
      'history'
    )
    hasEditorLoadError.value = true
  }
}

// another window or the settings changed it
watch(
  () => quietRun.historyId,
  (id) => {
    if (!id) return
    filter.value = historyFilterOfOrigin('quietRun')
    profileFilter.value = ALL_HISTORY_PROFILES
    searchQuery.value = ''
    selectedId.value = id
    quietRun.historyId = undefined
    void loadEditorHistory()
  },
  { immediate: true }
)

useEditorHistoryChanges(() => void loadEditorHistory())

const removeEditorItem = (item: HistoryListItem) => removal.remove(item.id)

const onEditorAction = async (actionId: string, item: HistoryListItem) => {
  switch (actionId) {
    case 'toEditor':
      toEditor(item)
      break
    case 'copy':
      await copyText(item.value)
      break
    case 'originalToEditor':
      if (item.original) editorNavigation.toEditor(item.original.text)
      break
    case 'copyOriginal':
      if (item.original) await copyText(item.original.text)
      break
    case 'remove':
      await removeEditorItem(item)
      break
    case 'openChat':
      await openChat(item)
      break
  }
}

/** Opens the conversation a quick request answer came from */
const openChat = async (item: HistoryListItem) => {
  const entry = historyItemsById.value.get(item.id)
  if (!entry?.chatId) return
  await ipcStore.callOrNotify('open_main_chat', {
    chatId: entry.chatId,
    ...(entry.profileId && { profileId: entry.profileId }),
  })
}

const toEditor = (item: HistoryListItem) => {
  editorNavigation.toEditor(item.value)
}
</script>

<style scoped>
.history-search {
  display: flex;
  flex-direction: column;
  gap: var(--space-sm);
}

.history-filters {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-sm);
  width: 100%;
  min-width: 0;
}

.history-filters :deep(.segmented-control) {
  display: inline-flex;
  flex-wrap: wrap;
  white-space: normal;
  max-width: 100%;
  flex-shrink: 1;
  min-width: 0;
  row-gap: 4px;
}

.history-filters :deep(.segmented-option) {
  white-space: nowrap;
}

.history-profile-select {
  width: 11rem;
  max-width: 100%;
}

.history-page {
  display: flex;
  flex-direction: column;
  gap: var(--space-md);
  width: 100%;
  height: 100%;
  min-height: 0;
  padding: var(--space-md) var(--space-lg) 0;
}

.history-notice {
  margin-bottom: var(--space-sm);
}

.history-notice.is-error {
  color: var(--color-error);
  border-color: color-mix(in srgb, var(--color-error) 35%, var(--app-border));
}
</style>
