<template>
  <div class="settings-stack">
    <SettingsSection
      v-if="props.task || props.titleKey || props.hintKey"
      :title="props.titleKey ? t(props.titleKey) : undefined"
      :info="props.hintKey ? t(props.hintKey) : undefined"
    >
      <SettingsTaskModel v-if="props.task" :task="props.task" />
    </SettingsSection>
    <SettingsSection bare>
      <ShortcutSlots
        :items="slots"
        stacked
        @move="moveItem"
        @add="addItem"
        @remove="removeItem"
      >
        <template #item="{ item, index }">
          <div class="flex flex-col gap-2 w-full">
            <FieldInput
              :model-value="item.name"
              :placeholder="t('settings.name')"
              :aria-label="t('settings.name')"
              class="font-medium"
              @update:model-value="updateItem(index, 'name', $event)"
            />
            <FieldPromptTextArea
              :model-value="item.rule"
              :placeholder="t(props.promptPlaceholderKey ?? 'settings.rule')"
              :aria-label="t(props.promptPlaceholderKey ?? 'settings.rule')"
              :modal-title="
                item.name || t(props.promptPlaceholderKey ?? 'settings.rule')
              "
              @update:model-value="updateItem(index, 'rule', $event)"
            />
          </div>
        </template>
      </ShortcutSlots>
    </SettingsSection>
    <SettingsSection
      v-if="unslotted.length"
      :title="t('settings.unslottedRulesTitle')"
      bare
    >
      <div class="unslotted-list">
        <div v-for="item in unslotted" :key="item.id" class="unslotted-card">
          <div class="unslotted-card-fields">
            <FieldInput
              :model-value="item.name"
              :placeholder="t('settings.name')"
              :aria-label="t('settings.name')"
              class="font-medium"
              @update:model-value="updateItemById(item.id, 'name', $event)"
            />
            <FieldPromptTextArea
              :model-value="item.rule"
              :placeholder="t(props.promptPlaceholderKey ?? 'settings.rule')"
              :aria-label="t(props.promptPlaceholderKey ?? 'settings.rule')"
              :modal-title="
                item.name || t(props.promptPlaceholderKey ?? 'settings.rule')
              "
              @update:model-value="updateItemById(item.id, 'rule', $event)"
            />
          </div>
          <div class="unslotted-card-actions">
            <Button
              v-if="hasFreeSlot"
              size="sm"
              variant="ghost"
              icon="mdi:keyboard-outline"
              @click="assignToFreeSlot(item.id)"
            >
              {{ t('settings.assignFreeSlot') }}
            </Button>
            <IconButton
              size="sm"
              variant="ghost"
              icon="mdi:trash-can-outline"
              :label="t('common.delete')"
              @click="requestDeleteById(item)"
            />
          </div>
        </div>
      </div>
    </SettingsSection>
    <ConfirmModal
      :open="Boolean(itemToDelete)"
      :title="t('settings.deleteRuleConfirmTitle')"
      :message="
        t('settings.deleteRuleConfirmMessage', {
          name: itemToDelete?.label ?? '',
        })
      "
      :confirm-text="t('common.delete')"
      danger
      @confirm="confirmDelete"
      @cancel="itemToDelete = null"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, onUnmounted, ref } from 'vue'

import { useI18n } from '../../composables/use-i18n'
import { useSettingsContext } from '../../composables/use-settings-context'
import {
  type SlotLibrary,
  type SlotLibraryItem,
  assignSlotItemToFreeSlot,
  findSlotItem,
  moveSlotItem,
  placeNewSlotItem,
  removeSlotItemById,
  slotItemLabel,
  slotItemList,
  unslottedSlotItems,
  updateSlotItem,
  withoutEmptySlotItems,
} from '../../lib/shortcut-slots/slot-library'
import {
  firstFreeSlotIndex,
  nextNumberedId,
} from '../../lib/shortcut-slots/slot-prompt'
import Button from '../common/Button.vue'
import ConfirmModal from '../common/ConfirmModal.vue'
import FieldInput from '../common/FieldInput.vue'
import FieldPromptTextArea from '../common/FieldPromptTextArea.vue'
import IconButton from '../common/IconButton.vue'
import SettingsSection from './SettingsSection.vue'
import SettingsTaskModel from './SettingsTaskModel.vue'
import ShortcutSlots from './ShortcutSlots.vue'
import {
  type LlmTask,
  type MainActionConfig,
  SHORTCUT_SLOT_KEYS,
} from '@tyco/shared'

type Library = SlotLibrary<SlotLibraryItem>
type MainAction = MainActionConfig

/**
 * The settings of a rule library: the styles, the transformations, or the
 * prompts of a prompt page
 */
const props = defineProps<{
  task?: LlmTask
  titleKey?: string
  hintKey?: string
  /** The config key of the library */
  libraryKey?: 'styling' | 'transformations'
  /**
   * The library itself, in place of `libraryKey`; changes go to
   * `update:library`, and the owner drops its empty items
   */
  library?: Library
  /** The start of a new item id */
  idPrefix: string
  promptPlaceholderKey?: string
  /** Whether a main action runs the item `id` */
  isMainActionOf?: (action: MainAction, id: string) => boolean
}>()

const emit = defineEmits<{ (e: 'update:library', library: Library): void }>()

const { t } = useI18n()
const { draft: userConfig } = useSettingsContext()

const library = (): Library =>
  props.library ??
  (props.libraryKey
    ? userConfig.value[props.libraryKey]
    : { items: [], slots: {} })
const slots = computed(() => slotItemList(library()))
const unslotted = computed(() => unslottedSlotItems(library()))
const hasFreeSlot = computed(() => firstFreeSlotIndex(library().slots) >= 0)

function setLibrary(next: Library) {
  if (props.library) emit('update:library', next)
  else if (props.libraryKey) userConfig.value[props.libraryKey] = next
}

/** Main actions of removed items would point nowhere */
function dropMainActions(removedIds: readonly string[]) {
  if (!removedIds.length || !props.isMainActionOf) return
  if (userConfig.value.actionPages) {
    for (const page of userConfig.value.actionPages) {
      if (!page.slots) continue
      page.slots = Object.fromEntries(
        Object.entries(page.slots).filter(
          ([, action]) =>
            !action ||
            !removedIds.some((id) => props.isMainActionOf!(action, id))
        )
      )
    }
  }
  if (userConfig.value.customActionSlots) {
    userConfig.value.customActionSlots = userConfig.value.customActionSlots.map(
      (slot) =>
        slot.action &&
        removedIds.some((id) => props.isMainActionOf!(slot.action!, id))
          ? { ...slot, action: null }
          : slot
    )
  }
}

function moveItem(from: number, to: number) {
  setLibrary(moveSlotItem(library(), from, to))
}

function addItem(index: number) {
  setLibrary(
    placeNewSlotItem(library(), index, {
      id: nextNumberedId(library().items, props.idPrefix),
      name: '',
      rule: '',
    })
  )
}

const itemToDelete = ref<{ id: string; label: string } | null>(null)

function deleteById(itemId: string) {
  setLibrary(removeSlotItemById(library(), itemId))
  dropMainActions([itemId])
}

function requestDeleteById(item: SlotLibraryItem) {
  if (!item.name.trim() && !item.rule.trim()) {
    deleteById(item.id)
    return
  }
  itemToDelete.value = { id: item.id, label: slotItemLabel(item) }
}

function confirmDelete() {
  const target = itemToDelete.value
  itemToDelete.value = null
  if (target) deleteById(target.id)
}

function removeItem(index: number) {
  const itemId = library().slots[SHORTCUT_SLOT_KEYS[index]!]
  if (!itemId) return
  const item = findSlotItem(library().items, itemId)
  if (!item) {
    deleteById(itemId)
    return
  }
  requestDeleteById(item)
}

function updateItem(
  index: number,
  field: keyof SlotLibraryItem,
  value: unknown
) {
  const item = slots.value[index]
  if (typeof value !== 'string' || !item) return
  setLibrary(updateSlotItem(library(), item.id, { [field]: value }))
}

function updateItemById(
  itemId: string,
  field: keyof SlotLibraryItem,
  value: unknown
) {
  if (typeof value !== 'string') return
  setLibrary(updateSlotItem(library(), itemId, { [field]: value }))
}

function assignToFreeSlot(itemId: string) {
  setLibrary(assignSlotItemToFreeSlot(library(), itemId))
}

onUnmounted(() => {
  if (props.library || !props.libraryKey) return
  const current = library()
  const cleaned = withoutEmptySlotItems(current)
  if (cleaned.items.length === current.items.length) return
  const keptIds = new Set(cleaned.items.map((item) => item.id))
  setLibrary(cleaned)
  dropMainActions(
    current.items.filter((item) => !keptIds.has(item.id)).map((item) => item.id)
  )
})
</script>

<style scoped>
.unslotted-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-sm);
}

.unslotted-card {
  display: flex;
  align-items: flex-start;
  gap: var(--space-sm);
  padding: var(--space-sm);
  border: 1px solid var(--app-border);
  border-radius: var(--radius-lg);
  background: var(--app-surface);
}

.unslotted-card-fields {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-xs);
}

.unslotted-card-actions {
  display: flex;
  align-items: center;
  gap: var(--space-xs);
  flex-shrink: 0;
}
</style>
