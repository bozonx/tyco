import { describe, expect, it, vi } from 'vitest'
import type { DesktopCall } from '../ipc/ipc-model'
import { createEditorHistoryModel } from './editor-history'
import { createInputHistorySession } from './input-history-session'
import { createEditorInputModel } from '../editor-input/editor-input-model'

it('waits for pending writes before reading editor history', async () => {
  let finish!: (value: { success: true; result: string }) => void
  const call = vi
    .fn<DesktopCall>()
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        })
    )
    .mockResolvedValueOnce({
      success: true,
      result: [{ id: 'entry', text: 'Draft', kind: 'draft', createdAt: 1 }],
    })
  const model = createEditorHistoryModel({ call: call as DesktopCall })
  const write = model.saveOutput('Draft')
  const read = model.loadEditorHistory()
  await Promise.resolve()
  expect(call).toHaveBeenCalledTimes(1)
  finish({ success: true, result: 'entry' })
  await Promise.all([write, read])
  expect(model.editorHistory.value[0]?.id).toBe('entry')
})

describe('editor history failure semantics', () => {
  it('does not remove an entry when the backend rejects the deletion', async () => {
    const call = vi
      .fn<DesktopCall>()
      .mockResolvedValue({ success: false, error: 'Disk error' })
    const model = createEditorHistoryModel({ call: call as DesktopCall })
    model.editorHistory.value = [
      { id: 'entry', text: 'Draft', kind: 'draft', createdAt: 1 },
    ]
    await expect(model.removeFromEditorHistory('entry')).rejects.toThrow(
      'Disk error'
    )
    expect(model.editorHistory.value).toHaveLength(1)
  })
})

it.each(['source', 'output'] as const)(
  'checkpoints the original draft when promotion to %s fails',
  async (kind) => {
    const call = vi
      .fn<DesktopCall>()
      .mockResolvedValueOnce({ success: false, error: 'Disk error' })
      .mockResolvedValue({ success: true, result: 'draft-id' })
    const history = createEditorHistoryModel({ call })
    const session = createInputHistorySession({
      save: history.saveEditorHistory,
      reportError: vi.fn(),
    })
    const editor = createEditorInputModel(session)
    history.onSourceClaim(editor.claimSource)
    history.onOutputClaim(editor.claimOutput)
    const text = '  Unsaved paragraph\n'
    editor.setValue(text)
    const promotion =
      kind === 'source'
        ? history.saveSource(text, 'correction')
        : history.saveOutput(text)
    editor.setValue('The editor has newer text')
    await expect(promotion).rejects.toThrow('Disk error')
    await session.flush()
    expect(call).toHaveBeenCalledWith('add_editor_history_item', {
      entry: { text, kind: 'draft' },
    })
    expect(editor.value.value).toBe('The editor has newer text')
    session.dispose()
  }
)
