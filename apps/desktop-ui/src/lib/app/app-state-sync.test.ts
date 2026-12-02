import { nextTick, ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_DESKTOP_VIEW_STATE, ActivationMode } from '@tyco/shared'
import {
  createAppStateSync,
  type AppStateSyncDependencies,
} from './app-state-sync'

function fixture(isQuickWindow = false) {
  const state = ref(structuredClone(DEFAULT_DESKTOP_VIEW_STATE))
  const locale = ref('en-US')
  const deps: AppStateSyncDependencies = {
    isQuickWindow,
    getDesktopState: () => state.value,
    getLocale: () => locale.value,
    reloadPlugins: vi.fn(async () => {}),
    syncLocale: vi.fn(),
    syncDocumentLanguage: vi.fn(),
    updateTitle: vi.fn(),
    replaceEditorValue: vi.fn(),
    getEditorValue: () => '',
    focusEditor: vi.fn(),
    startChatWithAttachment: vi.fn(),
    getEditorSelection: () => '',
    reportError: vi.fn(),
  }
  const sync = createAppStateSync(deps)
  sync.start()
  return { state, locale, deps, sync }
}

describe('application state synchronization', () => {
  it('reloads plugin contributions when development mode changes', async () => {
    const f = fixture()
    try {
      f.state.value.userConfig.isInDevelopment = true
      await nextTick()
      expect(f.deps.reloadPlugins).toHaveBeenCalledExactlyOnceWith(
        f.state.value.userConfig
      )
      delete f.state.value.userConfig.isInDevelopment
      await nextTick()
      expect(f.deps.reloadPlugins).toHaveBeenCalledTimes(2)
    } finally {
      f.sync.stop()
    }
  })

  it('reacts only to language inputs and locale changes when updating document language', async () => {
    const f = fixture()
    vi.mocked(f.deps.syncDocumentLanguage).mockClear()
    f.state.value.userConfig.appearance.theme = 'dark'
    f.state.value.userConfig.llm.tasks.chat.rule = 'Updated rules'
    await nextTick()
    expect(f.deps.syncDocumentLanguage).not.toHaveBeenCalled()
    f.state.value.userConfig.language.ui = 'tr-TR'
    await nextTick()
    expect(f.deps.syncLocale).toHaveBeenLastCalledWith('tr-TR')
    expect(f.deps.syncDocumentLanguage).toHaveBeenCalledOnce()
    f.locale.value = 'tr-TR'
    await nextTick()
    expect(f.deps.updateTitle).toHaveBeenCalledTimes(2)
    f.sync.stop()
  })

  it('captures editor and chat selection once per activation in the main window', async () => {
    const f = fixture()
    Object.assign(f.state.value, {
      activationId: 1,
      mode: ActivationMode.EDITOR,
      isWindowShown: true,
      selectedText: 'Editor selection',
    })
    await nextTick()
    expect(f.deps.replaceEditorValue).toHaveBeenCalledWith('Editor selection')
    expect(f.deps.focusEditor).toHaveBeenCalledOnce()
    f.state.value.selectedText = 'Late duplicate'
    await nextTick()
    expect(f.deps.replaceEditorValue).toHaveBeenCalledOnce()
    Object.assign(f.state.value, {
      activationId: 2,
      mode: ActivationMode.CHAT,
      selectedText: ' Chat context ',
    })
    await nextTick()
    expect(f.deps.startChatWithAttachment).toHaveBeenCalledWith({
      text: 'Chat context',
      source: 'selection',
    })
    f.sync.stop()
    f.state.value.activationId = 3
    await nextTick()
    expect(f.deps.startChatWithAttachment).toHaveBeenCalledOnce()
  })

  it('does not capture selections in the quick window and stops plugin effects on disposal', async () => {
    const f = fixture(true)
    Object.assign(f.state.value, {
      activationId: 1,
      mode: ActivationMode.EDITOR,
      isWindowShown: true,
      selectedText: 'Text',
    })
    f.state.value.userConfig.plugins.example = { isEnabled: true, settings: {} }
    await nextTick()
    expect(f.deps.replaceEditorValue).not.toHaveBeenCalled()
    expect(f.deps.reloadPlugins).toHaveBeenCalledOnce()
    f.sync.stop()
    f.state.value.userConfig.plugins.example = {
      isEnabled: false,
      settings: {},
    }
    f.state.value.userConfig.language.ui = 'es-AR'
    await nextTick()
    expect(f.deps.reloadPlugins).toHaveBeenCalledOnce()
    expect(f.deps.syncLocale).toHaveBeenCalledOnce()
  })

  it('reports asynchronous synchronization failures', async () => {
    const f = fixture()
    const error = new Error('Unavailable')
    vi.mocked(f.deps.reloadPlugins).mockRejectedValue(error)
    f.state.value.userConfig.plugins.example = { isEnabled: true, settings: {} }
    await nextTick()
    await Promise.resolve()
    expect(f.deps.reportError).toHaveBeenCalledExactlyOnceWith(error)
    f.sync.stop()
  })
})
