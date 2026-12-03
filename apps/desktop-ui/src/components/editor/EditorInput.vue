<template>
  <div ref="hostRef" class="main-input" />

  <EditorContextMenu
    v-if="menu"
    :x="menu.x"
    :y="menu.y"
    :bottom="menu.bottom"
    :items="menu.items"
    :placement="menu.placement"
    @close="closeMenu"
  />
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'

import { useEditorActions } from '../../composables/use-editor-actions'
import { useI18n } from '../../composables/use-i18n'
import { useMarkupMode } from '../../composables/use-markup-mode'
import useToast from '../../composables/use-toast'
import {
  StaleClipboardError,
  copySelection,
  cutSelection,
  pasteFromClipboard,
  pastePlainFromClipboard,
} from '../../lib/editor/clipboard'
import type { ContextMenuRequest } from '../../lib/editor/context-menu'
import { createEditorState } from '../../lib/editor/create-editor-state'
import {
  openEditorSearch,
  setEditorPhrases,
} from '../../lib/editor/editor-search'
import {
  applyStoreEdit,
  selectAll,
  setPlaceholder,
} from '../../lib/editor/editor-sync'
import { markdownCommands } from '../../lib/editor/markdown-commands'
import { setMarkdownPreview } from '../../lib/editor/markdown-preview'
import { buildMarkupItems } from '../../lib/editor/markup-menu'
import type {
  EditorMenuCommands,
  EditorMenuGroups,
} from '../../lib/editor/menu-builder'
import { actionIcon, buildContextMenu } from '../../lib/editor/menu-builder'
import type { EditorMenuItem, MenuPlacement } from '../../lib/editor/menu-item'
import { createEditorSpellcheck } from '../../lib/editor/spellcheck'
import {
  SPELLCHECK_LANGUAGES,
  type SpellcheckPreference,
  spellcheckLanguage,
} from '../../lib/editor/spellcheck-language'
import {
  addSpellcheckWord,
  readSpellcheckPreference,
  readSpellcheckWords,
  writeSpellcheckPreference,
} from '../../lib/editor/spellcheck-preferences'
import type { ActionItem } from '../../stores/action-menu'
import { useActionMenuStore } from '../../stores/action-menu'
import { useDesktopStore } from '../../stores/desktop'
import type { EditItem } from '../../stores/edit-menu'
import { useEditMenuStore } from '../../stores/edit-menu'
import { useEditorInputStore } from '../../stores/editor-input'
import { MenuModals, useMenuModalsStore } from '../../stores/menu-modals'
import EditorContextMenu from './EditorContextMenu.vue'
import {
  isolateHistory,
  redo,
  redoDepth,
  undo,
  undoDepth,
} from '@codemirror/commands'
import { EditorView } from '@codemirror/view'

const editorInputStore = useEditorInputStore()
const menuModalsStore = useMenuModalsStore()
const actionMenuStore = useActionMenuStore()
const editMenuStore = useEditMenuStore()
const desktopStore = useDesktopStore()
const { toastKey } = useToast()
const { t, locale } = useI18n()
const spellingPreference = ref(readSpellcheckPreference())
const spellingLanguage = computed(() =>
  spellcheckLanguage(spellingPreference.value, locale.value)
)
const spellcheck = createEditorSpellcheck(() =>
  toastKey('editor.spelling.unavailable', 'error')
)
const { getLabel, doAction, doEdit } = useEditorActions()

const hostRef = ref<HTMLElement | null>(null)

interface OpenMenu {
  x: number
  y: number
  bottom: number
  placement: MenuPlacement
  items: EditorMenuItem[]
}

const menu = ref<OpenMenu | null>(null)

const { isMarkupShown, toggleShowMarkup } = useMarkupMode()

let view: EditorView | null = null

const closeMenu = (restoreFocus = false): void => {
  menu.value = null

  // the menu took keyboard focus, so the editor has to get it back
  if (restoreFocus) view?.focus()
}

/** Wrapper around clipboard operations: throws exception if access is denied */
const withClipboard = async (run: () => Promise<void>): Promise<void> => {
  try {
    await run()
  } catch (error) {
    if (error instanceof StaleClipboardError)
      toastKey('toast.textTransformStale', 'warn')
    else toastKey('editor.menu.clipboardUnavailable', 'error')
  }
}

const commands: EditorMenuCommands = {
  search: () => {
    if (view) openEditorSearch(view)
  },
  undo: () => {
    if (!view) return

    undo(view)
    view.focus()
  },
  redo: () => {
    if (!view) return

    redo(view)
    view.focus()
  },
  cut: () => withClipboard(() => cutSelection(view!)),
  copy: () => withClipboard(() => copySelection(view!)),
  paste: () =>
    withClipboard(() =>
      pasteFromClipboard(view!, desktopStore.userConfig.markdown.format)
    ),
  pastePlain: () => withClipboard(() => pastePlainFromClipboard(view!)),
  selectAll: () => {
    if (!view) return

    selectAll(view)
    view.focus()
  },
}

const editItems = (items: EditItem[], group: string): EditorMenuItem[] =>
  items.map((item, index) => ({
    id: `${group}-${item.id || item.labelKey || item.name || index}`,
    label: getLabel(item),
    icon: item.icon,
    disabled: item.selectionOnly && !editorInputStore.hasSelection,
    action: () => doEdit(item),
  }))

/** Transforms and actions — the same ones as the buttons around the editor */
const menuGroups = (): EditorMenuGroups => ({
  caseItems: editItems(editMenuStore.getCaseItems(), 'case'),
  formatItems: editItems(editMenuStore.getFormatItems(), 'format'),
  otherEditItems: editItems(editMenuStore.getOtherEditItems(), 'edit'),
  actionItems: actionMenuStore
    .getActionsMenu()
    .map((item: ActionItem, index: number) => ({
      id: item.id || item.labelKey || item.name || `action-${index}`,
      label: getLabel(item),
      icon: actionIcon(item.id, item.icon),
      disabled: item.disabled,
      action: () => doAction(item),
    })),
  markupItems: buildMarkupItems({
    shortcuts: desktopStore.userConfig.editor.shortcuts,
    t,
    run: (command) => {
      if (!view) return

      markdownCommands[command](view)
      view.focus()
    },
    isMarkupShown: isMarkupShown.value,
    toggleShowMarkup,
  }),
})

function configureSpelling() {
  if (!view) return
  const language = spellingLanguage.value
  spellcheck.configure(
    view,
    language,
    language ? readSpellcheckWords(language) : []
  )
}

function selectSpellingLanguage(preference: SpellcheckPreference) {
  spellingPreference.value = preference
  try {
    writeSpellcheckPreference(preference)
  } catch {
    toastKey('editor.spelling.saveFailed', 'error')
  }
}

function spellingMenu(): EditorMenuItem {
  const names = new Intl.DisplayNames(locale.value, { type: 'language' })
  return {
    id: 'spelling',
    label: t('editor.spelling.title'),
    icon: 'mdi:spellcheck',
    children: [
      {
        id: 'auto',
        label: t('editor.spelling.interfaceLanguage'),
        action: () => selectSpellingLanguage('auto'),
      },
      ...SPELLCHECK_LANGUAGES.map((language) => ({
        id: language,
        label: names.of(language) ?? language,
        action: () => selectSpellingLanguage(language),
      })),
      {
        id: 'off',
        label: t('editor.spelling.off'),
        action: () => selectSpellingLanguage('off'),
      },
    ].map((item) => ({
      ...item,
      icon: item.id === spellingPreference.value ? 'mdi:check' : undefined,
    })),
  }
}

function openContextMenu(request: ContextMenuRequest): void {
  if (!view) return

  const target = view
  const document = target.state.doc
  const language = spellingLanguage.value
  const word = language && spellcheck.misspellingAt(request.pos)
  const isCurrent = () =>
    view === target &&
    target.state.doc === document &&
    spellingLanguage.value === language
  const suggestions: EditorMenuItem[] = []
  if (word && language) {
    suggestions.push(
      {
        id: 'spelling-add',
        label: t('editor.spelling.add'),
        action: () => {
          if (!isCurrent()) return
          try {
            spellcheck.configure(
              target,
              language,
              addSpellcheckWord(language, word.text)
            )
          } catch {
            toastKey('editor.spelling.saveFailed', 'error')
          }
        },
      },
      {
        id: 'spelling-ignore',
        label: t('editor.spelling.ignore'),
        action: () => {
          if (isCurrent()) spellcheck.ignore(target, word.text)
        },
      }
    )
  }
  const items = buildContextMenu({
    t,
    commands,
    groups: menuGroups(),
    selected: Boolean(request.selectedText),
    canUndo: undoDepth(target.state) > 0,
    canRedo: redoDepth(target.state) > 0,
    suggestions: [...suggestions, spellingMenu()],
  })
  menu.value = {
    x: request.x,
    y: request.y,
    bottom: request.bottom,
    placement: 'point',
    items,
  }
  const openedMenu = menu.value
  if (!word) return
  void spellcheck.suggestions(word.text).then((replacements) => {
    if (!isCurrent() || menu.value !== openedMenu || !replacements.length)
      return
    openedMenu.items = [
      ...replacements.map((replacement, index) => ({
        id: `spelling-replace-${index}`,
        label: replacement,
        accent: index === 0,
        action: () => {
          if (!isCurrent()) {
            toastKey('toast.textTransformStale', 'warn')
            return
          }
          target.dispatch({
            changes: { from: word.from, to: word.to, insert: replacement },
            selection: { anchor: word.from + replacement.length },
            annotations: isolateHistory.of('full'),
            userEvent: 'input.spellcheck',
          })
          target.focus()
        },
      })),
      ...items,
    ]
  })
}

watch([spellingLanguage, spellingPreference], configureSpelling)

function openInsertMenu(): void {
  if (menuModalsStore.hasOpenModal || menuModalsStore.pendingModal) return
  editorInputStore.captureResultSource(editorInputStore.actionText())
  menuModalsStore.nextModal(MenuModals.INSERT, {
    text: editorInputStore.actionText(),
  })
}

onMounted(() => {
  if (!hostRef.value) return

  view = new EditorView({
    parent: hostRef.value,
    state: createEditorState({
      doc: editorInputStore.value,
      placeholder: t('input.textPlaceholder'),
      ariaLabel: t('editor.inputLabel'),
      t,
      paste: true,
      spellcheck: spellcheck.extensions,
      getMarkdownSettings: () => desktopStore.userConfig.markdown.format,
      onPastePlain: () => void commands.pastePlain(),
      markdownPreview: !isMarkupShown.value,
      getEditorShortcuts: () => desktopStore.userConfig.editor.shortcuts,
      onToggleMarkup: toggleShowMarkup,
      onOpenActions: openInsertMenu,
      onContextMenu: openContextMenu,
      onDocChange: (value) => editorInputStore.setValue(value),
      onDocReplace: (value) => editorInputStore.replaceUserValue(value),
      onSelectionChange: (text, start, end) =>
        editorInputStore.setSelection(text, start, end),
    }),
  })

  configureSpelling()
  editorInputStore.requestFocus()
})

onUnmounted(() => {
  editorInputStore.checkpointHistory()
  view?.destroy()
  view = null
})

// Store value and selection -> editor in one transaction: otherwise AI
// edits would split into two Ctrl+Z steps. Own edits are skipped
// by comparing with the document.
watch(
  () => [
    editorInputStore.value,
    editorInputStore.selectionStart,
    editorInputStore.selectionEnd,
  ],
  () => {
    if (!view) return

    applyStoreEdit(view, {
      value: editorInputStore.value,
      selectionStart: editorInputStore.selectionStart,
      selectionEnd: editorInputStore.selectionEnd,
      source: editorInputStore.lastEditSource,
    })
  }
)

watch(isMarkupShown, (show) => {
  if (view) setMarkdownPreview(view, !show)
})

// Language change
watch(
  () => t('input.textPlaceholder'),
  (text) => {
    if (view) {
      setPlaceholder(view, text)
      setEditorPhrases(view, t)
      setMarkdownPreview(view, !isMarkupShown.value)
    }
  }
)

// set focus on close modal
watch(
  () => menuModalsStore.hasOpenModal,
  (value) => {
    if (!value) editorInputStore.requestFocus()
  }
)

// handle focus
watch(
  () => editorInputStore.focusRequestCount,
  (newValue, oldValue) => {
    if (newValue > oldValue) view?.focus()
  }
)

// handle select all
watch(
  () => editorInputStore.searchRequestCount,
  () => {
    if (view) openEditorSearch(view)
  }
)

watch(
  () => editorInputStore.selectAllRequestCount,
  (newValue, oldValue) => {
    if (newValue > oldValue && view) {
      selectAll(view)
      view.focus()
    }
  }
)
</script>

<style scoped>
.main-input {
  display: flex;
  width: 100%;
  height: 100%;
  min-width: 0;
  padding: 0;
  overflow: hidden;
  border: none;
  outline: none;
  background-color: transparent;
}

/* Remaining editor styling is in lib/editor/theme.ts, so colors are pulled
   from app theme CSS variables */
.main-input :deep(.cm-editor) {
  flex: 1;
  min-width: 0;
  height: 100%;
  outline: none;
}
</style>
