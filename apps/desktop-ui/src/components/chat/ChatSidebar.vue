<template>
  <aside class="chat-sidebar">
    <div class="sidebar-header">
      <Button
        variant="primary"
        class="flex-1"
        size="sm"
        icon="mdi:plus"
        :disabled="
          chatStore.isGenerating || (!!projectFilterId && !canStartFilteredChat)
        "
        @click="startChat"
      >
        {{ t(projectFilterId ? 'chat.newProjectChat' : 'chat.newChat') }}
      </Button>
      <IconButton
        size="sm"
        variant="ghost"
        :active="effectiveSection === 'chats' && isSearchOpen"
        @click="toggleSearch"
        :label="t('chat.searchChats')"
        icon="mdi:magnify"
      />
      <IconButton
        size="sm"
        variant="ghost"
        @click="emit('collapse')"
        :label="t('chat.collapseSidebar')"
        icon="mdi:dock-left"
      />
    </div>

    <div v-if="profile" class="sidebar-sections">
      <div class="sidebar-sections-tabs">
        <SegmentedControl
          v-model="activeSection"
          :label="profile.name"
          :options="sectionOptions"
          size="sm"
        />
      </div>
      <IconButton
        size="xs"
        variant="ghost"
        icon="mdi:cog-outline"
        :label="t('nav.settings')"
        @click="openProfileSettings"
      />
    </div>
    <ChatProfileProjects
      v-if="profile && activeSection === 'projects'"
      :profile="profile"
      :is-generating="chatStore.isGenerating"
      :project-id="chatStore.currentChatParams.projectId"
      @start-project-chat="startProjectChat"
      @open-project-chats="openProjectChats"
    />
    <ChatProfileMemory
      v-else-if="profile && activeSection === 'memory'"
      :profile="profile"
    />
    <template v-else>
      <InlineNotice
        v-if="removedChat"
        class="sidebar-notice"
        announcement="polite"
        icon="mdi:trash-can-outline"
        :message="t('history.itemRemoved')"
        appearance="surface"
        density="compact"
      >
        <Button
          size="xs"
          variant="ghost"
          icon="mdi:undo"
          @click="undoRemoveChat"
        >
          {{ t('history.undo') }}
        </Button>
      </InlineNotice>

      <SearchInput
        v-if="isSearchOpen"
        ref="searchInputRef"
        v-model="query"
        class="sidebar-search"
        size="sm"
        quiet
        :placeholder="t('chat.searchChats')"
        @keydown.esc="closeSearch"
      />

      <div v-if="projectFilterId" class="sidebar-project-filter">
        <AppIcon icon="mdi:folder-outline" size="sm" class="shrink-0" />
        <span class="sidebar-project-filter-name truncate">
          {{ projectLabel(projectFilterId) }}
        </span>
        <IconButton
          size="xs"
          variant="ghost"
          icon="mdi:close"
          :label="t('chat.clearProjectFilter')"
          @click="clearProjectFilter"
        />
      </div>

      <div class="chat-list-scroll regular-chats-scroll">
        <StateMessage
          v-if="regularGroups.length === 0"
          class="chat-list-empty"
          :message="
            query || projectFilterId
              ? t('history.nothingFound')
              : t('history.empty')
          "
        />
        <section
          v-for="group in regularGroups"
          :key="group.key"
          class="chat-group"
        >
          <h2>{{ t(`chat.group.${group.key}`) }}</h2>
          <ul class="chat-list">
            <li
              v-for="item in group.items"
              :key="item.id"
              class="chat-list-row"
            >
              <form
                v-if="renamingId === item.id"
                class="rename-form"
                @submit.prevent="finishRename(item)"
              >
                <input
                  ref="renameInputs"
                  v-model="renameValue"
                  :maxlength="MAX_CHAT_TITLE_LENGTH"
                  :aria-label="t('chat.renameChat')"
                  @keydown.esc="cancelRename"
                  @blur="finishRename(item)"
                />
              </form>
              <template v-else>
                <button
                  type="button"
                  class="chat-list-item"
                  :disabled="chatStore.isGenerating"
                  :class="{
                    'is-active': chatStore.currentChatParams?.id === item.id,
                  }"
                  :title="chatRowTitle(item)"
                  @pointerdown="preventMouseFocus"
                  @click="openChat(item.id)"
                >
                  <AppIcon
                    icon="mdi:message-outline"
                    size="sm"
                    class="shrink-0"
                  />
                  <span class="chat-list-label">
                    <span class="truncate">{{
                      item.title || t('common.empty')
                    }}</span>
                    <span
                      v-if="item.projectId"
                      class="chat-list-project truncate"
                    >
                      {{ projectLabel(item.projectId) }}
                    </span>
                  </span>
                </button>
                <DropdownMenu
                  size="xs"
                  square
                  hide-chevron
                  icon="mdi:dots-horizontal"
                  class="row-menu"
                  :title="t('common.more')"
                  align="right"
                  :items="getRowMenuItems(item)"
                />
              </template>
            </li>
          </ul>
        </section>
      </div>

      <!-- a search without matches among them hides the group -->
      <div
        v-if="quickRequestGroups.length > 0"
        class="quick-requests-container"
        :class="{ 'is-expanded': isQuickRequestsExpanded }"
      >
        <button
          type="button"
          class="quick-requests-header"
          :aria-expanded="isQuickRequestsExpanded"
          @pointerdown="preventMouseFocus"
          @click="isQuickRequestsExpanded = !isQuickRequestsExpanded"
        >
          <div class="header-title">
            <AppIcon
              icon="mdi:lightning-bolt-outline"
              size="sm"
              class="shrink-0"
            />
            <span class="truncate">{{ t('chat.quickAiRequests') }}</span>
            <span class="quick-requests-badge">
              {{ quickRequests.length }}
            </span>
          </div>
          <AppIcon
            :icon="
              isQuickRequestsExpanded ? 'mdi:chevron-down' : 'mdi:chevron-right'
            "
            size="sm"
            class="shrink-0"
          />
        </button>

        <div
          v-if="isQuickRequestsExpanded"
          class="chat-list-scroll quick-requests-scroll"
        >
          <section
            v-for="group in quickRequestGroups"
            :key="group.key"
            class="chat-group"
          >
            <h2>{{ t(`chat.group.${group.key}`) }}</h2>
            <ul class="chat-list">
              <li
                v-for="item in group.items"
                :key="item.id"
                class="chat-list-row"
              >
                <form
                  v-if="renamingId === item.id"
                  class="rename-form"
                  @submit.prevent="finishRename(item)"
                >
                  <input
                    ref="renameInputs"
                    v-model="renameValue"
                    :maxlength="MAX_CHAT_TITLE_LENGTH"
                    :aria-label="t('chat.renameChat')"
                    @keydown.esc="cancelRename"
                    @blur="finishRename(item)"
                  />
                </form>
                <template v-else>
                  <button
                    type="button"
                    class="chat-list-item"
                    :disabled="chatStore.isGenerating"
                    :class="{
                      'is-active': chatStore.currentChatParams?.id === item.id,
                    }"
                    :title="item.title"
                    @pointerdown="preventMouseFocus"
                    @click="openChat(item.id)"
                  >
                    <AppIcon
                      icon="mdi:lightning-bolt-outline"
                      size="sm"
                      class="shrink-0 text-primary"
                    />
                    <span class="truncate">{{
                      item.title || t('common.empty')
                    }}</span>
                  </button>
                  <DropdownMenu
                    size="xs"
                    square
                    hide-chevron
                    icon="mdi:dots-horizontal"
                    class="row-menu"
                    :title="t('common.more')"
                    align="right"
                    :items="getRowMenuItems(item)"
                  />
                </template>
              </li>
            </ul>
          </section>
        </div>
      </div>

      <div v-if="isChatHistoryInSession" class="sidebar-footer">
        <p class="history-disabled-hint">
          {{ t('history.sessionOnly') }}
        </p>
      </div>
    </template>

    <ConfirmModal
      :open="Boolean(chatToDelete)"
      :title="t('chat.deleteConfirmTitle')"
      :message="t('chat.deleteConfirmMessage')"
      :confirm-text="t('common.delete')"
      danger
      @confirm="confirmDeleteChat"
      @cancel="chatToDelete = null"
    />
  </aside>
</template>

<script setup lang="ts">
import { storeToRefs } from 'pinia'
import {
  type DeepReadonly,
  computed,
  nextTick,
  onUnmounted,
  ref,
  watch,
} from 'vue'

import { useChatScope } from '../../composables/use-chat-scope'
import { useCopyValue } from '../../composables/use-copy-value'
import { useI18n } from '../../composables/use-i18n'
import { useNow } from '../../composables/use-now'
import useToast from '../../composables/use-toast'
import {
  joinRef,
  splitRef,
  workspaceOfRef,
} from '../../lib/ai-profiles/profile-ref'
import { effectiveProjectPermission } from '../../lib/ai-profiles/project-access'
import { formatChatToMarkdown } from '../../lib/chat/chat-export'
import {
  filterChatHistory,
  groupChatHistory,
} from '../../lib/chat/chat-history-list'
import { isChatHistoryOnDisk } from '../../lib/chat/chat-history-settings'
import { clientLogger } from '../../lib/logger'
import { profileTab, projectTab } from '../../lib/settings/settings-navigation'
import { preventMouseFocus } from '../../lib/ui/focus'
import { appNavigation } from '../../navigation'
import { useAiProfilesStore } from '../../stores/ai-profiles'
import { useChatLayoutStore } from '../../stores/chat-layout'
import { useDesktopStore } from '../../stores/desktop'
import { useMenuModalsStore } from '../../stores/menu-modals'
import AppIcon from '../common/AppIcon.vue'
import Button from '../common/Button.vue'
import ConfirmModal from '../common/ConfirmModal.vue'
import DropdownMenu, { type DropdownMenuItem } from '../common/DropdownMenu.vue'
import IconButton from '../common/IconButton.vue'
import InlineNotice from '../common/InlineNotice.vue'
import SearchInput from '../common/SearchInput.vue'
import SegmentedControl from '../common/SegmentedControl.vue'
import StateMessage from '../common/StateMessage.vue'
import ChatProfileMemory from './ChatProfileMemory.vue'
import ChatProfileProjects from './ChatProfileProjects.vue'
import type { AiProfile, Chat, ChatSummary } from '@tyco/shared'

/** The storage refuses longer titles, see `rename_chat` */
const MAX_CHAT_TITLE_LENGTH = 120
const CHAT_SEARCH_DEBOUNCE_MS = 200

const props = defineProps<{ profile?: DeepReadonly<AiProfile> }>()

const emit = defineEmits<{ (e: 'collapse'): void; (e: 'navigate'): void }>()
const { t } = useI18n()
const { toastKey } = useToast()
const copyValue = useCopyValue()
const { chat: chatStore } = useChatScope()
/** The chats of the shown chat only: "Ask AI" or one profile */
const history = chatStore.history
const desktopStore = useDesktopStore()
const aiProfilesStore = useAiProfilesStore()
const menuModalsStore = useMenuModalsStore()
const { sidebarSection: activeSection } = storeToRefs(useChatLayoutStore())

void history.loadChatHistory().catch((error) => {
  clientLogger.warn(`Could not load the chats: ${String(error)}`, 'chat')
  toastKey('history.operationFailed', 'error')
})

const effectiveSection = computed(() =>
  props.profile ? activeSection.value : 'chats'
)
const sectionOptions = computed(() => [
  { id: 'chats' as const, name: t('chat.sidebarChats') },
  { id: 'projects' as const, name: t('settings.projectsTitle') },
  { id: 'memory' as const, name: t('chat.sidebarMemory') },
])

function openProfileSettings() {
  if (!props.profile) return
  menuModalsStore.closeAll()
  void appNavigation.goToConfig(profileTab(props.profile.id))
}

const isSearchOpen = ref(false)
const searchInputRef = ref<{ focus(): void } | null>(null)
const query = ref('')
const projectFilterId = ref<string | null>(null)
const filteredProjectRef = computed(() =>
  props.profile && projectFilterId.value
    ? joinRef(workspaceOfRef(props.profile.id), projectFilterId.value)
    : undefined
)
const canStartFilteredChat = computed(() => {
  const ref = filteredProjectRef.value
  return Boolean(
    ref &&
    aiProfilesStore.getProject(ref) &&
    effectiveProjectPermission(props.profile?.projectPermissions, ref)
  )
})

watch(
  () => props.profile?.id,
  () => {
    projectFilterId.value = null
  }
)

function openProjectChats(projectRef: string) {
  projectFilterId.value = splitRef(projectRef).id
  if (props.profile) activeSection.value = 'chats'
}

function clearProjectFilter() {
  projectFilterId.value = null
}

async function toggleSearch() {
  const wasOnOtherSection =
    Boolean(props.profile) && activeSection.value !== 'chats'
  if (props.profile) activeSection.value = 'chats'
  isSearchOpen.value = wasOnOtherSection || !isSearchOpen.value
  if (isSearchOpen.value) {
    await nextTick()
    searchInputRef.value?.focus?.()
  } else {
    query.value = ''
  }
}

function closeSearch() {
  isSearchOpen.value = false
  query.value = ''
}
const renamingId = ref<string | null>(null)
const renameValue = ref('')
const renameInputs = ref<HTMLInputElement[]>([])
const chatToDelete = ref<string | null>(null)
/** The undo lives with the chat, so closing the sidebar does not lose it */
const removedChat = computed(() => chatStore.removedChat)
const undoRemoveChat = () => chatStore.undoRemoveChat()

const isChatHistoryInSession = computed(
  () =>
    !isChatHistoryOnDisk(
      desktopStore.userConfig,
      chatStore.profileId,
      aiProfilesStore.workspaceChatHistoryOf(chatStore.profileId)
    )
)

/** Chats whose messages match the query, found in storage */
const matchedIds = ref<Set<string> | null>(null)
let searchTimer: ReturnType<typeof setTimeout> | undefined
let searchRun = 0

/**
 * Which chats there are and when each last changed: the search runs again when
 * a chat comes, goes or gets a message. The storage caches the text of
 * unchanged chats, so a new run reads only what changed
 */
const chatListKey = computed(() =>
  history.chatHistory
    .map((item) => `${item.id}:${item.lastMessageAt}`)
    .sort()
    .join('\n')
)

watch([query, chatListKey], ([value], [previousQuery]) => {
  clearTimeout(searchTimer)
  // the matches of the same query stay shown until the new run answers
  if (value !== previousQuery) matchedIds.value = null
  const run = ++searchRun
  if (!value.trim()) return
  searchTimer = setTimeout(async () => {
    try {
      const ids = await history.searchChats(value)
      if (run === searchRun) matchedIds.value = new Set(ids)
    } catch (error) {
      // the titles are still matched
      clientLogger.warn(`Chat search failed: ${String(error)}`, 'chat')
    }
  }, CHAT_SEARCH_DEBOUNCE_MS)
})

const now = useNow()

const regularChats = computed(() =>
  history.chatHistory.filter((item) => !item.isQuickRequest)
)
const quickRequests = computed(() =>
  history.chatHistory.filter((item) => Boolean(item.isQuickRequest))
)

const regularGroups = computed(() =>
  groupChatHistory(
    filterChatHistory(
      regularChats.value,
      query.value,
      matchedIds.value,
      projectFilterId.value
    ),
    now.value
  )
)

const quickRequestGroups = computed(() =>
  groupChatHistory(
    filterChatHistory(
      quickRequests.value,
      query.value,
      matchedIds.value,
      projectFilterId.value
    ),
    now.value
  )
)

const isQuickRequestsExpanded = ref(false)

watch(
  () => chatStore.currentChatParams?.id,
  (id) => {
    if (id && quickRequests.value.some((q) => q.id === id)) {
      isQuickRequestsExpanded.value = true
    }
  },
  { immediate: true }
)

watch(
  () => query.value.trim(),
  (q) => {
    if (q && quickRequestGroups.value.length > 0) {
      isQuickRequestsExpanded.value = true
    }
  }
)

function projectLabel(projectId: string) {
  const ref = joinRef(workspaceOfRef(props.profile?.id ?? ''), projectId)
  const project = aiProfilesStore.getProject(ref)
  const name = project?.name ?? projectId
  return project &&
    effectiveProjectPermission(props.profile?.projectPermissions, ref)
    ? name
    : t('chat.projectUnavailable', { name })
}

function chatRowTitle(item: ChatSummary) {
  const title = item.title || t('common.empty')
  return item.projectId ? `${title} · ${projectLabel(item.projectId)}` : title
}

function getRowMenuItems(item: ChatSummary): DropdownMenuItem[] {
  const projectRef =
    props.profile && item.projectId
      ? joinRef(workspaceOfRef(props.profile.id), item.projectId)
      : undefined
  return [
    {
      label: t('chat.renameChat'),
      icon: 'mdi:pencil-outline',
      action: () => beginRename(item),
    },
    {
      label: t('chat.copyMarkdown'),
      icon: 'mdi:content-copy',
      action: () => copyChatMarkdown(item.id),
    },
    {
      label: t('chat.deleteChat'),
      icon: 'mdi:trash-can-outline',
      action: () => {
        void requestDeleteChat(item.id)
      },
    },
    ...(projectRef && aiProfilesStore.getProject(projectRef)
      ? [
          {
            label: t('chat.projectSettings'),
            icon: 'mdi:cog-outline',
            separatorBefore: true,
            action: () => {
              menuModalsStore.closeAll()
              void appNavigation.goToConfig(projectTab(projectRef))
            },
          },
        ]
      : []),
  ]
}

async function copyChatMarkdown(id: string) {
  let targetChat: Chat | null
  // the open chat is newer in memory than in storage
  if (chatStore.currentChatParams?.id === id) {
    targetChat = {
      id,
      title: chatStore.currentChatParams.title || '',
      lastMessageAt: 0,
      messages: chatStore.messages,
    }
  } else {
    try {
      targetChat = await history.loadChat(id)
    } catch (error) {
      clientLogger.warn(`Could not read chat ${id}: ${String(error)}`, 'chat')
      toastKey('history.operationFailed', 'error')
      return
    }
  }
  if (!targetChat) {
    toastKey('chat.notFound', 'error')
    return
  }
  const md = formatChatToMarkdown(targetChat.messages, {
    title: targetChat.title,
  })
  if (await copyValue.copy(md)) toastKey('chat.markdownCopied', 'info')
}

async function startChat() {
  if (filteredProjectRef.value) {
    if (canStartFilteredChat.value)
      await startProjectChat(filteredProjectRef.value)
    return
  }
  if (props.profile) activeSection.value = 'chats'
  await chatStore.startNewChat()
  emit('navigate')
}

async function startProjectChat(projectId: string) {
  if (
    projectFilterId.value &&
    projectFilterId.value !== splitRef(projectId).id
  ) {
    projectFilterId.value = null
  }
  await chatStore.startProjectChat(projectId)
  activeSection.value = 'chats'
  emit('navigate')
}

async function openChat(id: string) {
  await chatStore.openChat(id)
  emit('navigate')
}

async function beginRename(item: ChatSummary) {
  renamingId.value = item.id
  renameValue.value = item.title
  await nextTick()
  renameInputs.value.at(-1)?.select()
}

function cancelRename() {
  renamingId.value = null
}

async function finishRename(item: ChatSummary) {
  if (renamingId.value !== item.id) return
  const title = renameValue.value.trim()
  renamingId.value = null
  if (!title || title === item.title) return
  try {
    await chatStore.renameChat(item.id, title)
  } catch {
    // The chat store reports rename failures.
  }
}

async function requestDeleteChat(id: string) {
  let isChatEmpty = false
  if (chatStore.currentChatParams?.id === id) {
    isChatEmpty = chatStore.messages.length === 0
  } else if (typeof history.loadChat === 'function') {
    try {
      const targetChat = await history.loadChat(id)
      isChatEmpty = !targetChat || targetChat.messages.length === 0
    } catch {
      isChatEmpty = false
    }
  }
  if (isChatEmpty) {
    await chatStore.removeChat(id)
    return
  }
  chatToDelete.value = id
}

async function confirmDeleteChat() {
  const id = chatToDelete.value
  chatToDelete.value = null
  if (!id) return
  await chatStore.removeChat(id)
}

onUnmounted(() => {
  clearTimeout(searchTimer)
})
</script>

<style scoped>
.chat-sidebar {
  display: flex;
  flex-direction: column;
  gap: var(--space-md);
  width: 16rem;
  flex-shrink: 0;
  height: 100%;
  padding: var(--space-md);
  border-right: 1px solid var(--app-border-subtle);
  background: var(--app-surface-raised);
}
.sidebar-header {
  display: flex;
  gap: var(--space-xs);
}
.sidebar-sections {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-xs);
  min-width: 0;
}
.sidebar-sections-tabs {
  min-width: 0;
  overflow-x: auto;
  scrollbar-width: none;
}
.sidebar-footer {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: var(--space-xs);
  padding-top: var(--space-xs);
  border-top: 1px solid var(--app-border-subtle);
}
.history-disabled-hint {
  margin: 0;
  color: var(--app-text-faint);
  font-size: var(--text-caption);
  line-height: 1.3;
}
.sidebar-notice {
  margin-bottom: var(--space-sm);
}
.sidebar-project-filter {
  display: flex;
  align-items: center;
  gap: var(--space-xs);
  padding: var(--space-xs) var(--space-xs) var(--space-xs) var(--space-sm);
  border: 1px solid var(--app-border-subtle);
  border-radius: var(--radius-sm);
  background: var(--app-surface-sunken);
  color: var(--app-text-muted);
  font-size: var(--text-caption);
  min-width: 0;
}
.sidebar-project-filter-name {
  flex: 1;
  min-width: 0;
  color: var(--color-base-content);
  font-weight: 500;
}
.chat-list-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.regular-chats-scroll {
  flex: 1;
  min-height: 0;
}
.quick-requests-container {
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  border-top: 1px solid var(--app-border-subtle);
  padding-top: var(--space-xs);
  max-height: 45%;
}
.quick-requests-container.is-expanded {
  flex: 1;
  min-height: 8rem;
}
.quick-requests-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  padding: var(--space-xs) var(--space-sm);
  border-radius: var(--radius-sm);
  color: var(--app-text-muted);
  font-size: var(--text-control);
  font-weight: 500;
  cursor: pointer;
  background: transparent;
  border: 0;
  text-align: left;
}
.quick-requests-header:hover {
  color: var(--color-base-content);
  background: var(--app-hover);
}
.header-title {
  display: flex;
  align-items: center;
  gap: var(--space-xs);
  min-width: 0;
}
.quick-requests-badge {
  padding: 0.05rem 0.4rem;
  border-radius: var(--radius-full);
  background: var(--app-surface-sunken);
  color: var(--app-text-faint);
  font-size: var(--text-micro);
  font-weight: 600;
}
.quick-requests-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  margin-top: var(--space-xs);
}
.chat-group + .chat-group {
  margin-top: var(--space-lg);
}
.chat-group h2 {
  margin: 0 0 var(--space-xs);
  padding: 0 var(--space-sm);
  color: var(--app-text-faint);
  font-size: var(--text-micro);
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}
.chat-list {
  display: flex;
  flex-direction: column;
  gap: 1px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.chat-list-row {
  position: relative;
  display: flex;
  align-items: center;
}
.chat-list-item {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  width: 100%;
  min-width: 0;
  padding: 0.5rem 2rem 0.5rem 0.625rem;
  border-radius: var(--radius-md);
  color: var(--app-text-muted);
  font-size: var(--text-control);
  text-align: left;
  cursor: pointer;
}
.chat-list-item:hover {
  color: var(--color-base-content);
  background: var(--app-hover);
}
.chat-list-item.is-active {
  color: var(--color-base-content);
  background: var(--app-active);
  font-weight: 500;
}
.chat-list-label {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.chat-list-project {
  font-size: var(--text-caption);
}
.row-menu {
  position: absolute;
  right: 0.25rem;
  display: inline-block;
  opacity: 0;
}
.chat-list-row:hover .row-menu,
.chat-list-row:focus-within .row-menu {
  opacity: 1;
}
@media (hover: none) {
  .row-menu {
    opacity: 1;
  }
}
.rename-form {
  width: 100%;
}
.rename-form input {
  width: 100%;
  height: 2rem;
  padding: 0 var(--space-sm);
  border: 1px solid var(--color-primary);
  border-radius: var(--radius-sm);
  background: var(--app-surface);
  outline: 0;
  font-size: var(--text-control);
}
</style>
