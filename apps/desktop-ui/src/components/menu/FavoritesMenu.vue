<template>
  <ActionOverlayLayout :title="t('menu.favorites')" other-actions-text="">
    <template #preview>
      <SearchShortcutGrid
        v-model:query="query"
        tall
        :items="filteredFavorites"
        :placeholder="t('settings.searchFavoritesPlaceholder')"
        :empty-text="
          allFavorites.length === 0
            ? t('settings.noFavorites')
            : t('favorites.noMatches')
        "
        :shortcuts-disabled="props.shortcutsDisabled"
        @select="selectFavorite"
        @escape="handleEsc"
      >
        <template #title="{ item }">
          <span v-if="item.name" class="favorite-name">{{ item.name }}</span>
        </template>
        <template #item="{ item }">
          <div class="favorite-cell-text">{{ item.text }}</div>
        </template>
      </SearchShortcutGrid>
      <InlineNotice
        v-if="!allFavorites.length"
        class="favorites-notice"
        kind="info"
        :message="t('favorites.emptyHint')"
      >
        <Button size="sm" variant="ghost" tabindex="-1" @click="openSettings">
          {{ t('common.openSettings') }}
        </Button>
      </InlineNotice>
    </template>
  </ActionOverlayLayout>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'

import { useCopyText } from '../../composables/use-copy-text'
import { useEditorNavigation } from '../../composables/use-editor-navigation'
import { useI18n } from '../../composables/use-i18n'
import { useInsertTarget } from '../../composables/use-insert-target'
import { useOverlayNav } from '../../composables/use-overlay-nav'
import { isQuickWindow } from '../../lib/desktop/window'
import { withErrorDetail } from '../../lib/errors/error-detail'
import { filterFavorites } from '../../lib/favorites/favorites-model'
import { useDesktopStore } from '../../stores/desktop'
import { useEditorInputStore } from '../../stores/editor-input'
import { useIpcStore } from '../../stores/ipc'
import { useMenuModalsStore } from '../../stores/menu-modals'
import Button from '../common/Button.vue'
import InlineNotice from '../common/InlineNotice.vue'
import ActionOverlayLayout from '../overlay/ActionOverlayLayout.vue'
import SearchShortcutGrid from './SearchShortcutGrid.vue'
import type { FavoriteConfig } from '@tyco/shared'

const props = withDefaults(defineProps<{ shortcutsDisabled?: boolean }>(), {
  shortcutsDisabled: false,
})

const { t } = useI18n()
const desktopStore = useDesktopStore()
const ipcStore = useIpcStore()
const menuModalsStore = useMenuModalsStore()
const editorNavigation = useEditorNavigation()
const editorInputStore = useEditorInputStore()
const insertTarget = useInsertTarget()
const copyText = useCopyText({ saveOutput: false })
const inQuickWindow = isQuickWindow()

const query = ref('')

const { handleEsc } = useOverlayNav()

const allFavorites = computed<FavoriteConfig[]>(() =>
  (desktopStore.userConfig.favorites?.items ?? []).filter((item) =>
    Boolean(item.text.trim())
  )
)

const filteredFavorites = computed<FavoriteConfig[]>(() =>
  filterFavorites(allFavorites.value, query.value)
)

let isSelecting = false

async function selectFavorite(favorite: FavoriteConfig) {
  if (isSelecting) return
  if (editorNavigation.isEditorPage()) {
    editorInputStore.replaceSelection(favorite.text, 'plain')
    menuModalsStore.closeAll()
    editorInputStore.requestFocus()
    return
  }

  const activationId = desktopStore.desktopState.activationId
  const isCurrent = () =>
    desktopStore.desktopState.activationId === activationId
  isSelecting = true
  try {
    if (insertTarget.canInsert.value) {
      const result = await ipcStore.call('paste_into_target_and_hide', {
        text: favorite.text,
      })
      if (!isCurrent()) return
      if (result.success) {
        menuModalsStore.closeAll()
      } else if (result.errorCode === 'pasteClipboardFallback') {
        const summary = t('toast.insertFailed')
        const body = withErrorDetail(
          t('selection.resultInClipboard'),
          result.error
        )
        ipcStore.reportFailure('paste_into_target_and_hide', body)
        await ipcStore.call('show_desktop_notification', { summary, body })
      } else {
        ipcStore.reportFailure('paste_into_target_and_hide', result.error)
      }
      return
    }

    if ((await copyText(favorite.text)) !== 'copied' || !isCurrent()) return
    menuModalsStore.closeAll()
    if (inQuickWindow) await ipcStore.callOrNotify('hide_window')
  } finally {
    isSelecting = false
  }
}

function openSettings() {
  void ipcStore.callOrNotify('activate_mode', {
    mode: 'config',
    settingsTab: 'favorites',
  })
}
</script>

<style scoped>
.favorite-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  margin-left: var(--space-xs);
}
.favorite-cell-text {
  font-size: var(--text-control);
  line-height: 1.35;
  color: var(--color-base-content);
  word-break: break-word;
  white-space: pre-wrap;
  display: -webkit-box;
  -webkit-line-clamp: 4;
  -webkit-box-orient: vertical;
  overflow: hidden;
  text-overflow: ellipsis;
  flex: 1 1 0%;
}
.favorites-notice {
  margin: var(--space-sm);
}
</style>
