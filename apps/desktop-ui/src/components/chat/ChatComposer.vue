<template>
  <div
    class="chat-composer"
    :class="{ 'is-dragging': draggingFiles }"
    @keydown="handleKeydown"
  >
    <ChatContextList />

    <InlineNotice
      v-if="chatStore.importingImages"
      announcement="polite"
      :message="t('chat.fileProcessing')"
    />
    <InlineNotice
      v-if="chatStore.imageModelRequired"
      kind="error"
      announcement="assertive"
      :message="t('chat.imageModelRequired')"
    />
    <Button
      v-if="
        !chatStore.omitHistoryImages &&
        !chatStore.pendingImages.length &&
        chatStore.messages.some((message) => message.images?.length)
      "
      size="xs"
      variant="ghost"
      @click="chatStore.omitHistoryImages = true"
    >
      {{ t('chat.continueWithoutImages') }}
    </Button>
    <InlineNotice
      v-if="chatStore.omitHistoryImages"
      announcement="polite"
      :message="t('chat.historyImagesOmitted')"
      ><Button
        size="xs"
        variant="ghost"
        @click="chatStore.omitHistoryImages = false"
        >{{ t('chat.restoreHistoryImages') }}</Button
      ></InlineNotice
    >
    <InlineNotice
      v-if="chatStore.trimmedTurnCount"
      announcement="polite"
      :message="t('chat.historyTrimmed', { count: chatStore.trimmedTurnCount })"
    />
    <InlineNotice
      v-if="
        chatStore.currentChatParams.attachments?.some(
          (item) =>
            item.mediaType === 'application/pdf' ||
            item.mediaType?.includes('wordprocessingml')
        )
      "
      :message="t('chat.documentTextHint')"
    />
    <ChatInput @send="emit('send')" />
    <input
      ref="filePicker"
      type="file"
      multiple
      class="hidden"
      :aria-label="t('chat.addFile')"
      @change="pickFiles"
    />

    <div class="chat-composer-bar">
      <IconButton
        size="sm"
        variant="ghost"
        :disabled="
          chatStore.isGenerating ||
          Boolean(chatStore.importingImages) ||
          hasReachedImageLimit
        "
        @click="filePicker?.click()"
        :label="hasReachedImageLimit ? t('chat.imageLimit') : t('chat.addFile')"
        icon="mdi:paperclip"
      />
      <IconButton
        size="sm"
        variant="ghost"
        :disabled="
          chatStore.isGenerating ||
          Boolean(chatStore.importingImages) ||
          isCapturingScreenshot ||
          hasReachedImageLimit
        "
        @click="takeScreenshot"
        :label="
          hasReachedImageLimit
            ? t('chat.imageLimit')
            : `${t('chat.takeScreenshot')} (${screenshotShortcut})`
        "
        icon="mdi:camera-outline"
      />
      <div ref="promptButtonAnchorRef" class="relative inline-block">
        <IconButton
          size="sm"
          variant="ghost"
          :active="isPromptPickerOpen"
          :disabled="chatStore.isGenerating"
          :label="t('chat.promptPresets')"
          icon="mdi:lightning-bolt-outline"
          @click="togglePromptPicker"
        />
        <ChatPromptsKeypad
          :is-open="isPromptPickerOpen"
          :anchor="promptButtonAnchorRef"
          @close="isPromptPickerOpen = false"
          @select="handlePromptSelect"
        />
      </div>
      <DropdownMenu
        size="xs"
        class="model-picker"
        tone="muted"
        max-trigger-width="16rem"
        icon="mdi:creation-outline"
        placement="top"
        :label="
          chatStore.selectedModel
            ? chatStore.selectedModel.isDeprecated
              ? `${chatStore.selectedModel.name} · ${t('settings.modelDeprecated')}`
              : chatStore.selectedModel.name
            : undefined
        "
        :title="t('chat.selectModel')"
        :items="modelMenuItems"
      />
      <span
        v-if="isToolCallingMissing"
        class="composer-hint composer-hint-warning"
        role="status"
      >
        {{ t('llmErrors.toolsRequired') }}
      </span>
      <span v-else class="composer-hint">{{ inputHint }}</span>
      <div class="composer-actions">
        <IconButton
          size="sm"
          variant="ghost"
          @click="voiceInput"
          :label="t('chat.voiceInput')"
          icon="mdi:microphone-outline"
        />
        <IconButton
          size="sm"
          :variant="chatStore.isGenerating ? 'neutral' : 'primary'"
          :disabled="!chatStore.isGenerating && !canSend"
          :aria-busy="chatStore.isGenerating || undefined"
          @click="
            chatStore.isGenerating ? chatStore.stopGeneration() : emit('send')
          "
          :label="
            chatStore.isGenerating ? t('chat.stop') : t('chat.sendMessage')
          "
          :icon="chatStore.isGenerating ? 'mdi:stop' : 'mdi:arrow-up'"
        />
      </div>
    </div>
  </div>
</template>
<script setup lang="ts">
import { computed, ref } from 'vue'

import { useChatScope } from '../../composables/use-chat-scope'
import { useChatVoiceInput } from '../../composables/use-chat-voice-input'
import { useI18n } from '../../composables/use-i18n'
import {
  isScreenshotShortcut,
  newlineShortcut,
  resolveSubmitKey,
  submitShortcut,
} from '../../lib/input-keys/input-keys'
import { filterSelectableModels } from '../../lib/llm/llm-config'
import { useDesktopStore } from '../../stores/desktop'
import { useIpcStore } from '../../stores/ipc'
import { useToastStore } from '../../stores/toast'
import Button from '../common/Button.vue'
import DropdownMenu, { type DropdownMenuItem } from '../common/DropdownMenu.vue'
import IconButton from '../common/IconButton.vue'
import InlineNotice from '../common/InlineNotice.vue'
import ChatContextList from './ChatContextList.vue'
import ChatInput from './ChatInput.vue'
import ChatPromptsKeypad from './ChatPromptsKeypad.vue'
import { MAX_CHAT_IMAGES_COUNT } from '@tyco/shared'

defineProps<{ canSend: boolean; draggingFiles: boolean }>()
const emit = defineEmits<{ send: [] }>()
const { chat: chatStore, input: chatInputStore } = useChatScope()
const desktopStore = useDesktopStore()
const { t } = useI18n()
const { openChatVoiceInput } = useChatVoiceInput()
const promptButtonAnchorRef = ref<HTMLElement | null>(null)
const isPromptPickerOpen = ref(false)

function togglePromptPicker() {
  isPromptPickerOpen.value = !isPromptPickerOpen.value
}

function handlePromptSelect(rule: string) {
  chatInputStore.insertText(rule)
  isPromptPickerOpen.value = false
}
const inputHint = computed(() => {
  const submitKey = resolveSubmitKey(desktopStore.userConfig?.editor?.submitKey)
  return t('chat.inputHint', {
    send: submitShortcut(submitKey),
    newline: newlineShortcut(),
  })
})
/** Chats need tool calling; the user learns it before sending */
const isToolCallingMissing = computed(
  () => chatStore.selectedModel?.canUseTools === false
)
const filePicker = ref<HTMLInputElement | null>(null)
function pickFiles(event: Event) {
  const input = event.target as HTMLInputElement
  void chatStore.addFiles(Array.from(input.files || []))
  input.value = ''
}
const modelMenuItems = computed<DropdownMenuItem[]>(() =>
  filterSelectableModels(
    chatStore.modelOptions,
    chatStore.selectedModel?.id
  ).map((option) => ({
    label: option.name,
    info: [
      option.providerLabel,
      ...(option.canUseImages ? [t('settings.vision')] : []),
      ...(option.canUseTools ? [] : [t('chat.noToolCalling')]),
      ...(option.isDeprecated ? [t('settings.modelDeprecated')] : []),
    ]
      .filter(Boolean)
      .join('\n'),
    selected: option.id === chatStore.selectedModel?.id,
    action: () => chatStore.selectModel(option.id),
  }))
)

const { toastKey } = useToastStore()
const ipcStore = useIpcStore()
const isCapturingScreenshot = ref(false)
const hasReachedImageLimit = computed(
  () => (chatStore.pendingImages?.length ?? 0) >= MAX_CHAT_IMAGES_COUNT
)

const isMac =
  typeof navigator !== 'undefined' &&
  /Mac|iPod|iPhone|iPad/.test(navigator.platform)
const screenshotShortcut = isMac ? '⌘⇧S' : 'Ctrl+Shift+S'

function handleKeydown(event: KeyboardEvent) {
  if (isScreenshotShortcut(event)) {
    event.preventDefault()
    void takeScreenshot()
  }
}

async function takeScreenshot() {
  if (
    isCapturingScreenshot.value ||
    chatStore.isGenerating ||
    Boolean(chatStore.importingImages)
  )
    return
  if (hasReachedImageLimit.value) {
    toastKey('chat.imageLimit', 'warn')
    return
  }
  isCapturingScreenshot.value = true
  try {
    const importId = crypto.randomUUID()
    const result = await ipcStore.call('capture_chat_screenshot', { importId })
    if (result.success) {
      if (result.result) {
        chatStore.addImage(result.result)
      }
    } else {
      toastKey('screenshot.failed', 'error')
    }
  } finally {
    isCapturingScreenshot.value = false
    chatInputStore.requestFocus()
  }
}

function voiceInput() {
  openChatVoiceInput({ finishBehavior: 'confirm' })
}
</script>
<style scoped>
.chat-composer {
  display: flex;
  flex-direction: column;
  gap: var(--space-sm);
  padding: var(--space-sm);
  border: 1px solid var(--app-border);
  border-radius: var(--radius-xl);
  background: var(--app-surface);
  box-shadow: var(--app-shadow-md);
}
.chat-composer:focus-within {
  border-color: color-mix(in oklab, var(--color-primary) 55%, transparent);
  box-shadow: var(--app-focus-ring);
}
.chat-composer-bar,
.composer-actions {
  display: flex;
  align-items: center;
  gap: var(--space-xs);
}
.chat-composer-bar {
  justify-content: space-between;
}
.model-picker {
  min-width: 0;
}
.composer-actions {
  flex-shrink: 0;
}
/* shown only while typing, in the space the bar has anyway */
.composer-hint {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  color: var(--app-text-faint);
  font-size: var(--text-micro);
  text-align: right;
  text-overflow: ellipsis;
  white-space: nowrap;
  opacity: 0;
  transition: opacity var(--transition-fast);
}
.chat-composer:focus-within .composer-hint {
  opacity: 1;
}

.composer-hint-warning {
  opacity: 1;
  color: var(--color-warning);
  white-space: normal;
}

.chat-composer.is-dragging {
  outline: 2px dashed var(--color-primary);
  outline-offset: 2px;
}
@media (max-width: 640px) {
  .composer-hint {
    visibility: hidden;
  }
}
</style>
