<template>
  <ActionOverlayLayout
    :other-actions-text="activeText"
    :title="t('menu.chatPrompts')"
    :on-esc="close"
  >
    <template #preview>
      <ContextPreview
        v-if="showContextPreview"
        v-model:disabled="isContextDisabled"
        v-model:text="draftText"
        editable
      />
    </template>

    <template #actions>
      <SearchShortcutGrid
        v-model:query="query"
        :items="filteredItems"
        :placeholder="t('chatPrompts.searchPlaceholder')"
        :empty-text="
          views.length ? t('chatPrompts.noMatches') : t('chatPrompts.empty')
        "
        :shortcuts-disabled="props.shortcutsDisabled"
        @select="runPrompt($event.view)"
        @escape="handleEsc"
      >
        <template #title="{ item }">
          <span class="chat-prompt-name">{{ item.view.label }}</span>
        </template>
        <template #item="{ item }">
          <ChatPromptProfileBadge :view="item.view" />
          <span class="chat-prompt-text">{{ item.view.prompt.rule }}</span>
        </template>
      </SearchShortcutGrid>
      <InlineNotice
        v-if="profileLoadError"
        kind="error"
        :message="profileLoadError"
      >
        <Button size="sm" variant="ghost" @click="retryProfiles">
          {{ t('common.retry') }}
        </Button>
      </InlineNotice>
      <InlineNotice
        v-else-if="!views.length"
        class="chat-prompts-notice"
        kind="info"
        :message="t('chatPrompts.emptyHint')"
      >
        <Button size="sm" variant="ghost" tabindex="-1" @click="openSettings">
          {{ t('chatPrompts.openSettings') }}
        </Button>
      </InlineNotice>
    </template>
  </ActionOverlayLayout>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'

import { useChatPrompts } from '../../composables/use-chat-prompts'
import { useI18n } from '../../composables/use-i18n'
import { useOverlayNav } from '../../composables/use-overlay-nav'
import {
  type ChatPromptView,
  filterChatPrompts,
} from '../../lib/chat-prompts/chat-prompts'
import type { ChatPromptsMenuParams } from '../../lib/modals/menu-modal-params'
import { useIpcStore } from '../../stores/ipc'
import { MenuModals, useMenuModalsStore } from '../../stores/menu-modals'
import ChatPromptProfileBadge from '../chat/ChatPromptProfileBadge.vue'
import Button from '../common/Button.vue'
import InlineNotice from '../common/InlineNotice.vue'
import ActionOverlayLayout from '../overlay/ActionOverlayLayout.vue'
import ContextPreview from '../overlay/ContextPreview.vue'
import SearchShortcutGrid from './SearchShortcutGrid.vue'

const props = withDefaults(defineProps<ChatPromptsMenuParams>(), {
  text: '',
  isContextDisabled: false,
  shortcutsDisabled: false,
})

const menuModalsStore = useMenuModalsStore()
const draftStepId = menuModalsStore.currentStepId
const draftText = ref(props.text)
const showContextPreview = ref(Boolean(props.text))
watch(
  () => props.text,
  (text) => {
    draftText.value = text
    if (text) showContextPreview.value = true
  }
)
watch(draftText, (text) => {
  const id = draftStepId
  if (id !== undefined)
    menuModalsStore.updateStep(id, MenuModals.CHAT_PROMPTS, { text })
})

const isContextDisabled = ref(props.isContextDisabled)
watch(
  () => props.isContextDisabled,
  (disabled) => (isContextDisabled.value = disabled)
)
watch(isContextDisabled, (disabled) => {
  if (draftStepId !== undefined)
    menuModalsStore.updateStep(draftStepId, MenuModals.CHAT_PROMPTS, {
      isContextDisabled: disabled,
    })
})
const activeText = computed(() =>
  isContextDisabled.value ? '' : draftText.value
)
const query = ref('')

const ipcStore = useIpcStore()
const { t } = useI18n()
const { handleEsc } = useOverlayNav()
const { views, profileLoadError, retryProfiles } = useChatPrompts()

/** The grid keys its cells by id */
const filteredItems = computed(() =>
  filterChatPrompts(views.value, query.value).map((view) => ({
    id: view.prompt.id,
    view,
  }))
)

function close() {
  handleEsc()
}

function runPrompt(view: ChatPromptView) {
  const prompt = view.prompt.rule.trim()
  if (!prompt) return
  menuModalsStore.nextModal(MenuModals.QUICK_AI_REQUEST, {
    text: activeText.value,
    profileId: view.runProfileId,
    prompt,
  })
}

function openSettings() {
  void ipcStore.callOrNotify('activate_mode', {
    mode: 'config',
    settingsTab: 'chat-prompts',
  })
}
</script>

<style scoped>
.chat-prompt-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 500;
}

.chat-prompt-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--text-caption);
  color: var(--app-text-muted);
}

.chat-prompts-notice {
  margin-top: var(--space-xs);
}
</style>
