<template>
  <div class="settings-stack">
    <SettingsSection :title="t('variables.listTitle')">
      <template #info>
        <InfoPopover
          :aria-label="t('common.info')"
          placement="bottom"
          align="start"
          panel-class="panel-wide"
        >
          <div class="variables-popover-content">
            <p class="variables-popover-hint">
              {{
                t('variables.hint', { example: variablePlaceholder('NAME') })
              }}
            </p>

            <div class="variables-popover-notice">
              <AppIcon
                icon="mdi:shield-alert-outline"
                size="sm"
                class="variables-popover-notice-icon"
              />
              <span class="variables-popover-notice-text">
                {{ t('variables.secretsNote') }}
              </span>
            </div>

            <div class="variables-popover-builtins">
              <div class="variables-popover-builtins-title">
                {{ t('variables.builtinTitle') }}
              </div>
              <p class="variables-popover-builtins-hint">
                {{ t('variables.builtinHint') }}
              </p>

              <div class="variables-popover-builtins-list">
                <div
                  v-for="item in builtins"
                  :key="item.name"
                  class="variables-popover-builtin-item"
                >
                  <div class="variables-popover-builtin-row">
                    <code class="variables-popover-builtin-name">{{
                      variablePlaceholder(item.name)
                    }}</code>
                    <CopyButton
                      v-if="item.name"
                      :value="variablePlaceholder(item.name)"
                      :label="t('common.copy')"
                      size="xs"
                    />
                  </div>
                  <span class="variables-popover-builtin-value">{{
                    item.value
                  }}</span>
                </div>
              </div>
            </div>
          </div>
        </InfoPopover>
      </template>

      <template #actions>
        <DropdownMenu
          variant="primary"
          class="add-btn"
          size="sm"
          icon="mdi:plus"
          align="right"
          :label="t('variables.create')"
          :items="createItems"
          data-testid="create-variable"
        />
      </template>

      <div class="variables-tab">
        <ConfirmModal
          :open="Boolean(pendingRemoval)"
          danger
          :title="t('variables.removeConfirmTitle')"
          :message="
            pendingRemoval?.usageCount
              ? t('variables.removeConfirmMessage', {
                  name: pendingRemoval.name,
                  count: pendingRemoval.usageCount,
                })
              : t('variables.removeConfirmPrompt', {
                  name: pendingRemoval?.name ?? '',
                })
          "
          :confirm-text="t('variables.remove')"
          @confirm="confirmRemove"
          @cancel="pendingRemoval = undefined"
        >
          <ul
            v-if="pendingRemoval?.usageCount"
            class="variable-users-list"
            data-testid="variable-remove-users"
          >
            <li v-for="line in pendingRemoval.userLines" :key="line">
              {{ line }}
            </li>
          </ul>
        </ConfirmModal>

        <InlineNotice
          v-if="unsetCount"
          class="variables-notice"
          kind="warning"
          appearance="surface"
          icon="mdi:alert-outline"
          :message="t('variables.unsetUsedOnDevice', { count: unsetCount })"
        />

        <p v-if="!variables.length" class="variables-empty">
          {{ t('variables.empty') }}
        </p>

        <div ref="listRef" class="variables-list">
          <div
            v-for="(variable, index) in variables"
            :key="variable.id"
            :ref="(el) => setItemRef(variable.id, el)"
            data-sortable-item
            class="variable-card"
            :class="{
              'is-sorting': isSorting,
              'is-dragged': draggedIndex === index,
              'is-new': newlyCreatedId === variable.id,
            }"
            :style="itemStyle(index)"
            :data-testid="`variable-${variable.id}`"
            @animationend="onAnimationEnd(variable.id)"
          >
            <div class="variable-card-drag">
              <DragHandle @drag="startDrag(index, $event)" />
            </div>

            <div class="variable-card-content">
              <div class="variable-card-header">
                <div class="variable-card-header-main">
                  <template v-if="nameDrafts[variable.id] !== undefined">
                    <InlineEditField
                      :ref="(el) => setNameInputRef(variable.id, el)"
                      :model-value="nameDrafts[variable.id]!"
                      input-class="font-mono variable-name-input"
                      :label="t('variables.name')"
                      :placeholder="t('variables.name')"
                      :normalize="normalizeVariableNameInput"
                      :error="nameErrors[variable.id]"
                      :note="
                        usageByVariableId[variable.id]?.count
                          ? t('variables.renameUpdates', {
                              count: usageByVariableId[variable.id]!.count,
                            })
                          : undefined
                      "
                      :test-id="`variable-name-input-${variable.id}`"
                      @update:model-value="setNameDraft(variable.id, $event)"
                      @commit="commitName(variable.id)"
                      @cancel="cancelRename(variable.id)"
                    />
                  </template>
                  <div v-else class="variable-name-row">
                    <span
                      class="font-mono variable-name"
                      :data-testid="`variable-name-${variable.id}`"
                      >{{ variable.name }}</span
                    >
                    <IconButton
                      icon="mdi:pencil-outline"
                      variant="ghost"
                      size="xs"
                      :label="t('variables.rename')"
                      :title="t('variables.rename')"
                      :data-testid="`variable-rename-${variable.id}`"
                      @click="startRename(variable.id)"
                    />
                  </div>
                </div>
                <div class="variable-card-actions">
                  <Badge
                    class="variable-usage-badge"
                    :tone="
                      usageByVariableId[variable.id]?.count
                        ? 'neutral'
                        : 'muted'
                    "
                    :title="usageByVariableId[variable.id]?.label"
                    :aria-label="usageByVariableId[variable.id]?.label"
                  >
                    {{ usageByVariableId[variable.id]?.count ?? 0 }}
                  </Badge>
                  <IconButton
                    icon="mdi:trash-can-outline"
                    variant="ghost"
                    size="sm"
                    :label="t('variables.remove')"
                    :title="t('variables.remove')"
                    @click="requestRemove(variable.id)"
                  />
                </div>
              </div>

              <div class="variable-value-section">
                <div class="variable-value-header">
                  <div class="variable-value-meta">
                    <span class="variable-value-label">{{
                      t('variables.value')
                    }}</span>
                    <span
                      v-if="
                        !hasValue(variable) &&
                        usageByVariableId[variable.id]?.count
                      "
                      class="variable-value-warning"
                    >
                      {{ t('variables.valueNotSet') }}
                    </span>
                  </div>
                  <div class="variable-value-actions">
                    <div
                      v-if="variable.isSecret"
                      class="variable-secret-mark"
                      :data-testid="`variable-secret-${variable.id}`"
                    >
                      <Badge tone="accent">
                        <AppIcon icon="mdi:lock-outline" size="sm" />
                        {{ t('variables.secret') }}
                      </Badge>
                      <InfoPopover
                        :aria-label="t('common.info')"
                        placement="bottom"
                        align="end"
                        panel-class="panel-wide"
                      >
                        <div class="variables-popover-content">
                          <p class="variables-popover-hint">
                            {{ t('variables.secretInfo') }}
                          </p>
                          <div class="variables-popover-builtins-title">
                            {{ t('variables.secretWhereTitle') }}
                          </div>
                          <ul class="variables-popover-list">
                            <li>{{ t('variables.secretWhereAi') }}</li>
                            <li>{{ t('variables.secretWhereUrl') }}</li>
                            <li>{{ t('variables.secretWhereHeaders') }}</li>
                            <li>{{ t('variables.secretWhereBody') }}</li>
                            <li>
                              {{
                                t('variables.secretWhereScript', {
                                  env: 'TYCO_VAR_NAME',
                                })
                              }}
                            </li>
                          </ul>
                          <p class="variables-popover-hint">
                            {{ t('variables.secretNotElsewhere') }}
                          </p>
                          <p class="variables-popover-hint">
                            {{ t('variables.secretOnDevice') }}
                          </p>
                        </div>
                      </InfoPopover>
                    </div>
                    <DropdownMenu
                      v-if="!variable.isSecret"
                      size="xs"
                      align="right"
                      icon="mdi:folder-search-outline"
                      :label="t('variables.browse')"
                      :items="browseItems(variable.id)"
                    />
                  </div>
                </div>
                <template v-if="variable.isSecret">
                  <SecretKeyField
                    :model-value="secretDrafts[variable.id] ?? ''"
                    :has-key="hasSecretValue(variable.id)"
                    :save="() => saveSecretValue(variable.id)"
                    :remove="() => removeSecretValue(variable.id)"
                    :data-testid="`variable-secret-value-${variable.id}`"
                    @update:model-value="secretDrafts[variable.id] = $event"
                  />
                  <SecretStorageNotice />
                  <SecretVariableAiOrigin
                    :model-value="variable.aiHttpOrigin"
                    :data-testid="`variable-ai-origin-${variable.id}`"
                    @update:model-value="
                      setVariableAiHttpOrigin(draft, variable.id, $event)
                    "
                  />
                </template>
                <FieldPromptTextArea
                  v-else
                  :ref="(el) => setValueRef(variable.id, el)"
                  class="variable-value-field"
                  :model-value="draft.variableValues[variable.id] ?? ''"
                  :placeholder="t('variables.valuePlaceholder')"
                  :modal-title="variable.name"
                  :rows="2"
                  auto-resize
                  :data-testid="`variable-value-${variable.id}`"
                  @update:model-value="
                    setVariableValue(draft, variable.id, $event)
                  "
                />
              </div>
              <VariableReferenceHints
                v-if="
                  !variable.isSecret &&
                  draft.variableValues[variable.id]?.trim()
                "
                :templates="[variablePlaceholder(variable.name)]"
              />
            </div>
          </div>
        </div>
      </div>
    </SettingsSection>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, reactive, ref } from 'vue'

import { useI18n } from '../../composables/use-i18n'
import { useSettingsContext } from '../../composables/use-settings-context'
import { useSortableList } from '../../composables/use-sortable-list'
import useToast from '../../composables/use-toast'
import { commandLabel } from '../../lib/commands/command-runtime'
import { moveItem } from '../../lib/sortable/sortable-list'
import {
  addVariable,
  hasVariableValue,
  nameIssueKey,
  removeVariable,
  renameVariableIn,
  setVariableAiHttpOrigin,
  setVariableValue,
  unsetUsedVariables,
  variableUsageCount,
  variableUsers,
} from '../../lib/variables/variables-settings'
import { useDesktopStore } from '../../stores/desktop'
import { useIpcStore } from '../../stores/ipc'
import { useSecretsStore } from '../../stores/secrets'
import AppIcon from '../common/AppIcon.vue'
import Badge from '../common/Badge.vue'
import ConfirmModal from '../common/ConfirmModal.vue'
import CopyButton from '../common/CopyButton.vue'
import DragHandle from '../common/DragHandle.vue'
import DropdownMenu, { type DropdownMenuItem } from '../common/DropdownMenu.vue'
import FieldPromptTextArea from '../common/FieldPromptTextArea.vue'
import IconButton from '../common/IconButton.vue'
import InfoPopover from '../common/InfoPopover.vue'
import InlineEditField from '../common/InlineEditField.vue'
import InlineNotice from '../common/InlineNotice.vue'
import SecretKeyField from './SecretKeyField.vue'
import SecretStorageNotice from './SecretStorageNotice.vue'
import SecretVariableAiOrigin from './SecretVariableAiOrigin.vue'
import SettingsSection from './SettingsSection.vue'
import VariableReferenceHints from './VariableReferenceHints.vue'
import {
  type VariableConfig,
  normalizeVariableNameInput,
  variablePlaceholder,
  variableSecretId,
} from '@tyco/shared'

/** `focusVariableId` opens the tab on the value of that variable */
const props = defineProps<{ focusVariableId?: string }>()

const { t } = useI18n()
const { draft } = useSettingsContext()
const desktop = useDesktopStore()
const ipc = useIpcStore()

const secretsStore = useSecretsStore()
const { toastError } = useToast()

const variables = computed(() => draft.value.variables)
/** Whether this device has the value of the secret variable `id` */
const hasSecretValue = (id: string): boolean =>
  Object.hasOwn(secretsStore.secrets, variableSecretId(id))
const hasValue = (variable: VariableConfig): boolean =>
  hasVariableValue(variable, draft.value, hasSecretValue)
const unsetCount = computed(
  () => unsetUsedVariables(draft.value, hasSecretValue).length
)

/** The secret values typed in, not saved yet */
const secretDrafts = reactive<Record<string, string>>({})
/** Stores the typed value of the secret variable `id` on this device */
async function saveSecretValue(id: string) {
  const value = secretDrafts[id]?.trim()
  if (!value) return
  try {
    await secretsStore.setSecret(variableSecretId(id), value)
    delete secretDrafts[id]
  } catch (error) {
    toastError(error, 'settings.keySaveFailed')
  }
}

async function removeSecretValue(id: string) {
  try {
    await secretsStore.removeSecret(variableSecretId(id))
  } catch (error) {
    toastError(error, 'settings.keyRemoveFailed')
  }
}

const listRef = ref<HTMLElement | null>(null)
const { draggedIndex, isSorting, startDrag, itemOffset } = useSortableList(
  listRef,
  moveVariable,
  { getItemKeys: () => variables.value.map((v) => v.id) }
)

function moveVariable(from: number, to: number) {
  draft.value.variables = moveItem(draft.value.variables, from, to)
}

const itemStyle = (index: number) => {
  const offset = itemOffset(index)
  return offset ? { transform: `translateY(${offset}px)` } : undefined
}

const newlyCreatedId = ref<string | null>(null)

function onAnimationEnd(id: string) {
  if (newlyCreatedId.value === id) {
    newlyCreatedId.value = null
  }
}

function nextVariableName(
  existingVariables: readonly VariableConfig[]
): string {
  const taken = new Set(existingVariables.map((v) => v.name.toUpperCase()))
  if (!taken.has('VAR')) return 'VAR'
  for (let i = 1; ; i += 1) {
    const candidate = `VAR_${i}`
    if (!taken.has(candidate)) return candidate
  }
}

const createItems = computed<DropdownMenuItem[]>(() => [
  {
    label: t('variables.createPlain'),
    icon: 'mdi:variable',
    action: () => handleCreateVariable(false),
  },
  {
    label: t('variables.createSecret'),
    icon: 'mdi:lock-outline',
    action: () => handleCreateVariable(true),
  },
])

async function handleCreateVariable(isSecret: boolean) {
  const name = nextVariableName(draft.value.variables)
  const result = addVariable(draft.value, name, '', isSecret)
  if (!result.ok) return
  newlyCreatedId.value = result.variable.id
  await startRename(result.variable.id)
}

/**
 * Names being typed, by variable id: a name is edited only after the pencil is
 * pressed (or on creation), as a rename rewrites what refers to it. It is
 * applied when the field is left or Enter is pressed; Escape drops it
 */
const nameDrafts = reactive<Record<string, string>>({})
const nameErrors = reactive<Record<string, string>>({})

async function startRename(id: string) {
  const variable = draft.value.variables.find((item) => item.id === id)
  if (!variable) return
  nameDrafts[id] = variable.name
  delete nameErrors[id]
  await nextTick()
  const nameInput = nameInputRefs.get(id)
  nameInput?.focus?.()
  nameInput?.select?.()
}

function cancelRename(id: string) {
  delete nameDrafts[id]
  delete nameErrors[id]
}

/**
 * A typed name is checked at once, so a character that cannot be there shows
 * while typing; an empty one only when applied, as it is still being typed
 */
function setNameDraft(id: string, name: string) {
  nameDrafts[id] = name
  const trimmed = name.trim()
  const issueKey = trimmed
    ? nameIssueKey(trimmed, draft.value.variables, id)
    : undefined
  if (issueKey) nameErrors[id] = t(issueKey)
  else delete nameErrors[id]
}

function commitName(id: string) {
  const name = nameDrafts[id]
  if (name === undefined) return
  const issueKey = renameVariableIn(draft.value, id, name)
  if (issueKey) {
    nameErrors[id] = t(issueKey)
    return
  }
  delete nameDrafts[id]
  delete nameErrors[id]
}

function remove(id: string) {
  removeVariable(draft.value, id)
  delete secretDrafts[id]
  delete nameDrafts[id]
  delete nameErrors[id]
}

/** The variable about to be removed, and what still refers to it */
const pendingRemoval = ref<{
  id: string
  name: string
  usageCount: number
  userLines: string[]
}>()

const usageCountOf = (name: string): number =>
  variableUsageCount(draft.value, name)

/** What refers to the variable `name`, a line per kind */
function userLinesOf(name: string): string[] {
  const users = variableUsers(draft.value, name, commandLabel)
  const line = (key: string, names: readonly string[]) =>
    names.length ? [t(key, { names: names.join(', ') })] : []
  return [
    ...line('variables.usersCommands', users.commandLabels),
    ...line('variables.usersProviders', users.providerLabels),
    ...line('variables.usersVariables', users.variableNames),
  ]
}

function isVariableEmpty(id: string): boolean {
  const variable = draft.value.variables.find((item) => item.id === id)
  if (!variable) return true
  if (hasValue(variable) || secretDrafts[id]?.trim()) return false
  const name = (nameDrafts[id] ?? variable.name).trim()
  if (name.length > 0 && !/^VAR(_\d+)?$/i.test(name)) return false
  return true
}

/**
 * Removes an empty and unused variable at once; asks first when any field is
 * set or it is used
 */
function requestRemove(id: string) {
  const variable = draft.value.variables.find((item) => item.id === id)
  if (!variable) return
  const usageCount = usageCountOf(variable.name)
  if (!usageCount && isVariableEmpty(id)) return remove(id)
  pendingRemoval.value = {
    id,
    name: variable.name,
    usageCount,
    userLines: usageCount ? userLinesOf(variable.name) : [],
  }
}

function confirmRemove() {
  if (pendingRemoval.value) remove(pendingRemoval.value.id)
  pendingRemoval.value = undefined
}

const itemRefs = new Map<string, HTMLElement>()
function setItemRef(id: string, el: unknown) {
  if (el instanceof HTMLElement) itemRefs.set(id, el)
  else itemRefs.delete(id)
}

const nameInputRefs = new Map<
  string,
  { focus?: () => void; select?: () => void }
>()
function setNameInputRef(id: string, el: unknown) {
  if (el)
    nameInputRefs.set(id, el as { focus?: () => void; select?: () => void })
  else nameInputRefs.delete(id)
}

const valueRefs = new Map<string, { focus?: () => void; $el?: Element }>()
function setValueRef(id: string, el: unknown) {
  if (el) valueRefs.set(id, el as { focus?: () => void; $el?: Element })
  else valueRefs.delete(id)
}

onMounted(async () => {
  if (!props.focusVariableId) return
  await nextTick()
  const field = valueRefs.get(props.focusVariableId)
  field?.$el?.scrollIntoView?.({ block: 'center' })
  field?.focus?.()
})

async function pick(
  variableId: string,
  command: 'pick_directory' | 'pick_file'
) {
  const result = await ipc.callOrNotify(command)
  if (typeof result.result === 'string')
    setVariableValue(draft.value, variableId, result.result)
}

function browseItems(variableId: string): DropdownMenuItem[] {
  return [
    {
      label: t('variables.browseFolder'),
      icon: 'mdi:folder-outline',
      action: () => pick(variableId, 'pick_directory'),
    },
    {
      label: t('variables.browseFile'),
      icon: 'mdi:file-outline',
      action: () => pick(variableId, 'pick_file'),
    },
  ]
}

const usageByVariableId = computed(() =>
  Object.fromEntries(
    variables.value.map((variable) => {
      const count = usageCountOf(variable.name)
      const label = count
        ? [
            t('variables.usedBy', { count }),
            ...userLinesOf(variable.name),
          ].join('\n')
        : t('variables.unused')
      return [variable.id, { count, label }]
    })
  )
)

const builtins = computed(() => [
  { name: 'TYCO_USER_DIR', value: desktop.userData?.path ?? '' },
  { name: 'TYCO_DEVICE_ID', value: desktop.userData?.deviceId ?? '' },
])
</script>

<style scoped>
.variables-popover-content {
  display: flex;
  flex-direction: column;
  gap: var(--space-sm);
  white-space: normal;
  color: var(--color-base-content);
}

.variables-popover-hint {
  margin: 0;
  font-size: var(--text-caption);
  line-height: var(--leading-normal);
}

.variables-popover-notice {
  display: flex;
  align-items: flex-start;
  gap: var(--space-xs);
  padding: var(--space-xs) var(--space-sm);
  border-radius: var(--radius-sm);
  background: var(--app-surface-sunken);
  font-size: var(--text-small);
  color: var(--app-text-muted);
  line-height: var(--leading-normal);
}

.variables-popover-notice-icon {
  flex-shrink: 0;
  margin-top: 2px;
  color: var(--color-warning, #f59e0b);
}

.variables-popover-builtins {
  display: flex;
  flex-direction: column;
  gap: var(--space-xxs);
  border-top: 1px solid var(--app-border);
  padding-top: var(--space-xs);
}

.variables-popover-builtins-title {
  font-weight: 600;
  font-size: var(--text-caption);
}

.variables-popover-builtins-hint {
  margin: 0;
  font-size: var(--text-small);
  color: var(--app-text-muted);
}

.variables-popover-builtins-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-xs);
  margin-top: var(--space-xxs);
}

.variables-popover-builtin-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: var(--space-xs);
  background: var(--app-surface);
  border-radius: var(--radius-sm);
  border: 1px solid var(--app-border);
}

.variables-popover-builtin-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-xs);
}

.variables-popover-builtin-name {
  font-family: var(--font-mono);
  font-size: var(--text-small);
  font-weight: 600;
  color: var(--color-primary);
}

.variables-popover-builtin-value {
  font-size: var(--text-small);
  color: var(--app-text-muted);
  word-break: break-all;
  overflow-wrap: anywhere;
}

.variables-tab {
  display: flex;
  flex-direction: column;
  gap: var(--space-sm);
}

.variables-notice {
  margin: var(--space-md);
  margin-bottom: 0;
}

.variables-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-sm);
  padding: var(--space-md);
}

.variable-card {
  display: flex;
  align-items: flex-start;
  gap: var(--space-xs);
  padding: var(--space-sm) var(--space-md);
  background-color: var(--app-surface-raised);
  border: 1px solid var(--app-border-subtle);
  border-radius: var(--radius-lg);
  transition:
    transform var(--transition-base),
    box-shadow var(--transition-fast),
    border-color var(--transition-fast),
    opacity var(--transition-fast);
}

.variable-card.is-sorting {
  transition:
    border-color var(--transition-fast),
    box-shadow var(--transition-fast),
    transform var(--transition-base);
}

.variable-card.is-dragged {
  position: relative;
  z-index: 10;
  box-shadow: var(--app-shadow-lg);
  border-color: var(--color-primary);
  background-color: var(--app-surface-elevated, var(--app-surface-raised));
  transition: none;
}

.variable-card.is-new {
  animation: variable-card-created 0.7s cubic-bezier(0.16, 1, 0.3, 1);
}

@keyframes variable-card-created {
  0% {
    opacity: 0;
    transform: translateY(-10px) scale(0.98);
    border-color: var(--color-primary);
    box-shadow: 0 0 0 4px
      color-mix(in oklab, var(--color-primary) 35%, transparent);
  }
  50% {
    opacity: 1;
    transform: translateY(0) scale(1);
    border-color: var(--color-primary);
    box-shadow: 0 0 0 4px
      color-mix(in oklab, var(--color-primary) 25%, transparent);
  }
  100% {
    opacity: 1;
    transform: translateY(0) scale(1);
    border-color: var(--app-border-subtle);
    box-shadow: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .variable-card.is-new {
    animation: none;
  }
}

.variable-card-drag {
  padding-top: var(--space-xs);
  flex-shrink: 0;
}

.variable-card-content {
  flex: 1 1 0%;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-sm);
}

.variable-card-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-sm);
}

.variable-card-header-main {
  flex: 1 1 0%;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-2xs);
}

.variable-name-input {
  font-weight: 600;
}

.variable-name-row {
  display: flex;
  align-items: center;
  gap: var(--space-2xs);
  min-width: 0;
  min-height: var(--control-size-sm);
}

.variable-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 600;
  font-size: var(--text-small);
  color: var(--color-base-content);
}

.variable-users-list {
  margin: 0;
  padding-left: var(--space-md);
  list-style: disc;
  color: var(--app-text-muted);
  font-size: var(--text-small);
  line-height: var(--leading-normal);
}

.variable-card-actions {
  display: flex;
  align-items: center;
  gap: var(--space-xs);
  flex-shrink: 0;
  min-height: var(--control-size-sm);
}

.variable-usage-badge {
  min-width: var(--control-size-xs);
  justify-content: center;
  font-variant-numeric: tabular-nums;
}

.variable-value-section {
  display: flex;
  flex-direction: column;
  gap: var(--space-xs);
}

.variable-value-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-sm);
}

.variable-value-meta {
  display: flex;
  align-items: center;
  gap: var(--space-xs);
  flex-wrap: wrap;
}

.variable-value-label {
  font-size: var(--text-small);
  font-weight: 600;
  color: var(--color-base-content);
}

.variable-value-warning {
  font-size: var(--text-caption);
  color: var(--color-warning, #f59e0b);
}

.variable-value-field {
  width: 100%;
}

.variable-value-actions {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
}

.variable-secret-mark {
  display: flex;
  align-items: center;
  gap: var(--space-2xs);
}

.variables-popover-list {
  margin: 0;
  padding-left: var(--space-md);
  list-style: disc;
  font-size: var(--text-caption);
  line-height: var(--leading-normal);
}

.variables-empty {
  color: var(--app-text-muted);
  font-size: var(--text-small);
  padding: var(--space-md);
  margin: 0;
}
</style>
