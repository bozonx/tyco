<template>
  <div class="settings-stack">
    <SettingsSection
      :title="t('settings.chatPromptsTab')"
      :info="t('settings.chatPromptsHint')"
    >
      <InlineNotice
        v-if="userConfig.isInDevelopment && aiProfilesStore.profileLoadError"
        kind="error"
        :message="aiProfilesStore.profileLoadError"
      >
        <Button size="sm" variant="ghost" @click="loadProfiles">
          {{ t('common.retry') }}
        </Button>
      </InlineNotice>
    </SettingsSection>
    <SettingsSection bare>
      <template #actions>
        <Button variant="primary" size="sm" icon="mdi:plus" @click="addPrompt">
          {{ t('settings.addChatPrompt') }}
        </Button>
      </template>

      <StateMessage
        v-if="!visiblePrompts.length"
        class="chat-prompts-empty"
        :message="t('chatPrompts.empty')"
      />

      <div v-else ref="listRef" class="chat-prompts-list">
        <div
          v-for="({ prompt, index }, visibleIndex) in visiblePrompts"
          :key="prompt.id"
          data-sortable-item
          class="chat-prompt-card"
          :class="{
            'is-sorting': isSorting,
            'is-dragged': draggedIndex === visibleIndex,
          }"
          :style="itemStyle(visibleIndex)"
        >
          <div class="chat-prompt-card-drag">
            <DragHandle @drag="startDrag(visibleIndex, $event)" />
          </div>
          <div class="chat-prompt-card-content">
            <div class="chat-prompt-card-row">
              <FieldInput
                class="chat-prompt-card-name"
                :model-value="prompt.name"
                :placeholder="t('settings.name')"
                :aria-label="t('settings.name')"
                @update:model-value="updatePrompt(index, { name: $event })"
              />
              <FieldSelect
                v-if="userConfig.isInDevelopment"
                class="chat-prompt-card-profile"
                :model-value="configProfileKey(prompt)"
                :options="profileOptions(prompt)"
                :aria-label="t('settings.chatPromptProfile')"
                :title="t('settings.chatPromptProfile')"
                @update:model-value="setProfile(index, $event)"
              />
            </div>
            <InlineNotice
              v-if="
                userConfig.isInDevelopment && isWorkspaceDisconnected(prompt)
              "
              kind="info"
              :message="t('chatPrompts.workspaceDisconnectedHint')"
            />
            <InlineNotice
              v-else-if="userConfig.isInDevelopment && isProfileMissing(prompt)"
              kind="warning"
              :message="t('chatPrompts.profileMissing')"
            />
            <FieldPromptTextArea
              :model-value="prompt.rule"
              :placeholder="t('settings.prompt')"
              :aria-label="t('settings.prompt')"
              :modal-title="prompt.name || t('settings.prompt')"
              @update:model-value="updatePrompt(index, { rule: $event })"
            />
            <InlineNotice
              v-if="isSlotItemWithoutRule(prompt)"
              kind="info"
              :message="t('settings.itemWithoutTextHint')"
            />
          </div>
          <div class="chat-prompt-card-actions">
            <IconButton
              size="sm"
              variant="ghost"
              icon="mdi:trash-can-outline"
              :label="t('common.delete')"
              @click="requestDeletePrompt(prompt)"
            />
          </div>
        </div>
      </div>
      <ConfirmModal
        :open="Boolean(promptToDelete)"
        :title="t('chatPrompts.deleteConfirmTitle')"
        :message="
          t('chatPrompts.deleteConfirmMessage', {
            name: promptToDelete ? chatPromptLabel(promptToDelete) : '',
          })
        "
        :confirm-text="t('common.delete')"
        @confirm="confirmDeletePrompt"
        @cancel="promptToDelete = null"
      />
    </SettingsSection>
  </div>
</template>

<script setup lang="ts">
import { type CSSProperties, computed, nextTick, ref } from 'vue'

import { useI18n } from '../../composables/use-i18n'
import { useSettingsContext } from '../../composables/use-settings-context'
import { useSortableList } from '../../composables/use-sortable-list'
import {
  configProfileFields,
  configProfileKey,
} from '../../lib/ai-profiles/profile-ref'
import {
  chatPromptLabel,
  chatPromptProfileOptions,
  describeChatPrompt,
  isChatPromptEmpty,
  moveChatPrompt,
  newChatPrompt,
  withoutChatPrompts,
} from '../../lib/chat-prompts/chat-prompts'
import { isSlotItemWithoutRule } from '../../lib/shortcut-slots/slot-library'
import { useAiProfilesStore } from '../../stores/ai-profiles'
import Button from '../common/Button.vue'
import ConfirmModal from '../common/ConfirmModal.vue'
import DragHandle from '../common/DragHandle.vue'
import FieldInput from '../common/FieldInput.vue'
import FieldPromptTextArea from '../common/FieldPromptTextArea.vue'
import FieldSelect from '../common/FieldSelect.vue'
import IconButton from '../common/IconButton.vue'
import InlineNotice from '../common/InlineNotice.vue'
import StateMessage from '../common/StateMessage.vue'
import SettingsSection from './SettingsSection.vue'
import { type ChatPromptConfig, type ChatPromptsConfig } from '@tyco/shared'

const { t } = useI18n()
const { draft: userConfig } = useSettingsContext()
const aiProfilesStore = useAiProfilesStore()

/** Loads the profiles the prompts may be given, again after a failure */
const loadProfiles = () => {
  if (userConfig.value.isInDevelopment)
    void aiProfilesStore.ensurePromptProfilesLoaded()
}
loadProfiles()

const listRef = ref<HTMLElement | null>(null)

const chatPrompts = computed<ChatPromptsConfig>(
  () => userConfig.value.chatPrompts
)
const prompts = computed(() => chatPrompts.value.items)
const visiblePrompts = computed(() =>
  prompts.value.flatMap((prompt, index) =>
    userConfig.value.isInDevelopment || !prompt.profileId
      ? [{ prompt, index }]
      : []
  )
)

function setPrompts(items: ChatPromptConfig[]) {
  userConfig.value.chatPrompts = { ...chatPrompts.value, items }
}

const { draggedIndex, isSorting, startDrag, itemOffset } = useSortableList(
  listRef,
  (from, to) => {
    const reordered = moveChatPrompt(
      visiblePrompts.value.map(({ prompt }) => prompt),
      from,
      to
    )
    const items = [...prompts.value]
    visiblePrompts.value.forEach(({ index }, position) => {
      items[index] = reordered[position]
    })
    setPrompts(items)
  }
)

const itemStyle = (index: number): CSSProperties | undefined => {
  const offset = itemOffset(index)
  if (!offset) return undefined
  return { transform: `translate3d(0, ${offset}px, 0)` }
}

const profileSources = computed(() => ({
  profiles: aiProfilesStore.profiles,
  areProfilesLoaded: aiProfilesStore.areProfilesLoaded,
  confirmedMissingProfileIds: aiProfilesStore.confirmedMissingProfileIds,
  connectedWorkspaceIds: aiProfilesStore.connectedWorkspaceIds,
}))

const isProfileMissing = (prompt: ChatPromptConfig) =>
  describeChatPrompt(prompt, profileSources.value).isProfileMissing

const isWorkspaceDisconnected = (prompt: ChatPromptConfig) =>
  describeChatPrompt(prompt, profileSources.value).isWorkspaceDisconnected

const profileOptions = (prompt: ChatPromptConfig) =>
  chatPromptProfileOptions(prompt, profileSources.value, {
    everyProfile: t('chatPrompts.everyProfile'),
    missingProfile: t('chatPrompts.missingProfile'),
    disconnectedWorkspace: t('chatPrompts.workspaceDisconnected'),
  })

function addPrompt() {
  setPrompts([...prompts.value, newChatPrompt()])
  void nextTick(() => {
    const cards = listRef.value?.querySelectorAll('.chat-prompt-card')
    const lastCard = cards?.[cards.length - 1] as HTMLElement | undefined
    lastCard?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' })
    lastCard?.querySelector('input')?.focus()
  })
}

function updatePrompt(index: number, patch: Partial<ChatPromptConfig>) {
  setPrompts(
    prompts.value.map((item, i) => (i === index ? { ...item, ...patch } : item))
  )
}

function setProfile(index: number, value: string | number | undefined) {
  // the main workspace is left out, so the prompt has one form of its reference
  const { profileId, vaultId } = configProfileFields(
    typeof value === 'string' ? value : ''
  )
  setPrompts(
    prompts.value.map((item, i) => {
      if (i !== index) return item
      const { vaultId: _previousVaultId, ...rest } = item
      return vaultId ? { ...rest, profileId, vaultId } : { ...rest, profileId }
    })
  )
}

/** Removes the prompts and the actions that run them */
function removePrompts(ids: readonly string[]) {
  if (!ids.length) return
  Object.assign(userConfig.value, withoutChatPrompts(userConfig.value, ids))
}

const promptToDelete = ref<ChatPromptConfig | null>(null)

function requestDeletePrompt(prompt: ChatPromptConfig) {
  if (isChatPromptEmpty(prompt)) {
    removePrompts([prompt.id])
    return
  }
  promptToDelete.value = prompt
}

function confirmDeletePrompt() {
  const prompt = promptToDelete.value
  promptToDelete.value = null
  if (prompt) {
    removePrompts([prompt.id])
  }
}

// a prompt left without a name and a text is not saved, see `settings-config.ts`
</script>

<style scoped>
.chat-prompts-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-sm);
}

.chat-prompt-card {
  display: flex;
  align-items: flex-start;
  gap: var(--space-xs);
  padding: var(--space-sm);
  background-color: var(--app-surface-raised);
  border: 1px solid var(--app-border-subtle);
  border-radius: var(--radius-lg);
  transition:
    transform var(--transition-base),
    opacity var(--transition-fast);
}

.chat-prompt-card.is-sorting {
  transition:
    border-color var(--transition-fast),
    box-shadow var(--transition-fast),
    transform var(--transition-base);
}

.chat-prompt-card.is-dragged {
  position: relative;
  z-index: 1;
  box-shadow: var(--app-shadow-lg);
  border-color: var(--color-primary);
  transition: none;
}

.chat-prompt-card-drag {
  padding-top: var(--space-xs);
  flex-shrink: 0;
}

.chat-prompt-card-content {
  flex: 1 1 0%;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-xs);
}

.chat-prompt-card-row {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-xs);
}

.chat-prompt-card-name {
  flex: 1 1 12rem;
  min-width: 0;
}

:deep(.chat-prompt-card-profile) {
  flex: 0 1 14rem;
  min-width: 0;
}

.chat-prompt-card-actions {
  flex-shrink: 0;
}

.chat-prompts-empty {
  padding: var(--space-xl) var(--space-md);
}
</style>
