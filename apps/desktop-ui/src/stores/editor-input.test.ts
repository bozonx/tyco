import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { loadFakeDesktop } from '../test/install-fake-desktop'
import { useEditorInputStore } from './editor-input'
import { useHistoryStore } from './history'

let desktop: Awaited<ReturnType<typeof loadFakeDesktop>>
beforeEach(async () => {
  desktop = await loadFakeDesktop()
  desktop.setState({ mode: 'editor', isWindowShown: true })
  vi.useFakeTimers()
})
afterEach(() => {
  desktop.dispose()
  vi.useRealTimers()
})

describe('editor input history recovery', () => {
  it('updates one draft during continuous editing and saves it before external replacement', async () => {
    const editor = useEditorInputStore()
    editor.setValue('First paragraph')
    await vi.advanceTimersByTimeAsync(5000)
    editor.setValue('First paragraph. Second paragraph.')

    // Replacing from history seals the previous user input without duplicating
    editor.replaceValue('Loaded from history')
    await useHistoryStore().flushInputs()

    expect(editor.value).toBe('Loaded from history')
    expect(desktop.backend.history).toHaveLength(1)
    expect(desktop.backend.history[0]).toMatchObject({
      text: 'First paragraph. Second paragraph.',
      kind: 'draft',
      origin: 'editor',
    })

    // Replacing again without editing the loaded text does not add a draft
    editor.replaceValue('Another loaded item')
    await useHistoryStore().flushInputs()
    expect(desktop.backend.history).toHaveLength(1)
  })

  it('checkpoints when the main window hides without splitting the active draft', async () => {
    const editor = useEditorInputStore()
    editor.setValue('Typed before hide')

    desktop.setState({ isWindowShown: false })
    await nextTick()
    await useHistoryStore().flushInputs()

    expect(desktop.backend.history).toHaveLength(1)
    const firstId = desktop.backend.history[0]?.id

    // Continuing to edit after reopening updates the same history entry
    desktop.setState({ isWindowShown: true })
    await nextTick()
    editor.setValue('Typed before hide, continued')
    await useHistoryStore().flushInputs()

    expect(desktop.backend.history).toHaveLength(1)
    expect(desktop.backend.history[0]?.id).toBe(firstId)
    expect(desktop.backend.history[0]?.text).toBe(
      'Typed before hide, continued'
    )
  })

  it('saves previous text on clear and whole-document user replacement', async () => {
    const editor = useEditorInputStore()
    editor.setValue('Draft one')
    editor.replaceUserValue('Draft two')
    await useHistoryStore().flushInputs()

    expect(desktop.backend.history).toHaveLength(2)
    expect(desktop.backend.history.map((item) => item.text)).toEqual([
      'Draft two',
      'Draft one',
    ])

    editor.clear()
    await useHistoryStore().flushInputs()
    expect(editor.value).toBe('')
    expect(desktop.backend.history).toHaveLength(2)
  })

  it('does not create a duplicate draft when the whole text is saved as an AI source', async () => {
    const editor = useEditorInputStore()
    editor.setValue('Text for AI')
    await useHistoryStore().saveSource('Text for AI', 'correction')
    editor.replaceValue('Corrected text', 'ai')
    await useHistoryStore().flushInputs()

    expect(desktop.backend.history).toHaveLength(1)
    expect(desktop.backend.history[0]).toMatchObject({
      text: 'Text for AI',
      kind: 'source',
    })
  })
})
