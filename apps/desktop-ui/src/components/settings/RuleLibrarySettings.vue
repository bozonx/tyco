<template>
  <div class="settings-stack">
    <SettingsSection :title="t(props.titleKey)" :info="t(props.hintKey)">
      <SettingsTaskModel :task="props.task" />
    </SettingsSection>
    <SettingsSection bare>
      <ShortcutSlots
        :items="slots"
        stacked
        :remove-label="t('settings.unassignShortcut')"
        remove-icon="mdi:keyboard-off-outline"
        @move="moveItem"
        @add="addItem"
        @remove="unassignItem"
      >
        <template #item="{ item }">
          <div class="flex flex-col gap-2 w-full">
            <FieldInput
              :model-value="item.name"
              :placeholder="t('settings.name')"
              :aria-label="t('settings.name')"
              class="font-medium"
              @update:model-value="updateItem(item.id, 'name', $event)"
            />
            <FieldPromptTextArea
              :model-value="item.rule"
              :placeholder="t('settings.rule')"
              :aria-label="t('settings.rule')"
              :modal-title="item.name || t('settings.rule')"
              @update:model-value="updateItem(item.id, 'rule', $event)"
            />
            <InlineNotice
              v-if="isSlotItemWithoutRule(item)"
              kind="info"
              :message="t('settings.itemWithoutTextHint')"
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
              @update:model-value="updateItem(item.id, 'name', $event)"
            />
            <FieldPromptTextArea
              :model-value="item.rule"
              :placeholder="t('settings.rule')"
              :aria-label="t('settings.rule')"
              :modal-title="item.name || t('settings.rule')"
              @update:model-value="updateItem(item.id, 'rule', $event)"
            />
            <InlineNotice
              v-if="isSlotItemWithoutRule(item)"
              kind="info"
              :message="t('settings.itemWithoutTextHint')"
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
              @click="requestDelete(item)"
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
      @confirm="confirmDelete"
      @cancel="itemToDelete = null"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'

import { useI18n } from '../../composables/use-i18n'
import { useSettingsContext } from '../../composables/use-settings-context'
import {
  type RuleLibraryKey,
  withoutRuleItems,
} from '../../lib/shortcut-slots/rule-libraries'
import {
  type SlotLibraryItem,
  assignSlotItemToFreeSlot,
  isSlotItemEmpty,
  isSlotItemWithoutRule,
  moveSlotItem,
  placeNewSlotItem,
  slotItemLabel,
  slotItemList,
  unassignSlotAt,
  unslottedSlotItems,
  updateSlotItem,
} from '../../lib/shortcut-slots/slot-library'
import {
  createLibraryItemId,
  firstFreeSlotIndex,
} from '../../lib/shortcut-slots/slot-prompt'
import Button from '../common/Button.vue'
import ConfirmModal from '../common/ConfirmModal.vue'
import FieldInput from '../common/FieldInput.vue'
import FieldPromptTextArea from '../common/FieldPromptTextArea.vue'
import IconButton from '../common/IconButton.vue'
import InlineNotice from '../common/InlineNotice.vue'
import SettingsSection from './SettingsSection.vue'
import SettingsTaskModel from './SettingsTaskModel.vue'
import ShortcutSlots from './ShortcutSlots.vue'
import type { LlmTask, StylingsConfig } from '@tyco/shared'

/**
 * The settings of a rule library: the styles or the transformations. A rule
 * taken off its key stays in the library, under the rules without a key; it is
 * deleted from there. Rules left without a name and a text are dropped when the
 * settings are saved, see `settings-config.ts`
 */
const props = defineProps<{
  task: LlmTask
  titleKey: string
  hintKey: string
  /** The config key of the library */
  libraryKey: RuleLibraryKey
  /** The start of a new item id */
  idPrefix: string
}>()

const { t } = useI18n()
const { draft: userConfig } = useSettingsContext()

// both libraries have the same shape
const library = (): StylingsConfig => userConfig.value[props.libraryKey]
const slots = computed(() => slotItemList(library()))
const unslotted = computed(() => unslottedSlotItems(library()))
const hasFreeSlot = computed(() => firstFreeSlotIndex(library().slots) >= 0)

function setLibrary(next: StylingsConfig) {
  userConfig.value[props.libraryKey] = next
}

function moveItem(from: number, to: number) {
  setLibrary(moveSlotItem(library(), from, to))
}

function addItem(index: number) {
  setLibrary(
    placeNewSlotItem(library(), index, {
      id: createLibraryItemId(props.idPrefix),
      name: '',
      rule: '',
    })
  )
}

const itemToDelete = ref<{ id: string; label: string } | null>(null)

function deleteItem(itemId: string) {
  Object.assign(
    userConfig.value,
    withoutRuleItems(userConfig.value, props.libraryKey, [itemId])
  )
}

/** An empty item goes at once: there is nothing to keep */
function unassignItem(index: number) {
  const item = slots.value[index]
  if (!item) return
  if (isSlotItemEmpty(item)) deleteItem(item.id)
  else setLibrary(unassignSlotAt(library(), index))
}

function requestDelete(item: SlotLibraryItem) {
  if (isSlotItemEmpty(item)) {
    deleteItem(item.id)
    return
  }
  itemToDelete.value = { id: item.id, label: slotItemLabel(item) }
}

function confirmDelete() {
  const target = itemToDelete.value
  itemToDelete.value = null
  if (target) deleteItem(target.id)
}

function updateItem(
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
