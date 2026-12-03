import { describe, expect, it, vi } from 'vitest'

import { createChatGenerationModel } from './chat-generation-model'
import { createChatPersistenceQueue } from './chat-persistence-queue'
import { prepareGenerationRequest } from './chat-request-preparation'
import { createChatSessionModel } from './chat-session-model'
import { createChatState } from './chat-state'
import type { ChatModelDependencies } from './chat-model-contracts'
import { createChatTitleController } from './chat-title-controller'
import { chatAnswer, streamChunk } from './testing'
import type { ChatToolLoopState } from '../chat-tools/chat-tool-loop'

function fixture() {
  const state = createChatState()
  const deps: ChatModelDependencies = {
    sendChatMessage: vi.fn(async () => chatAnswer('Answer')),
    generateChatTitle: vi.fn(async () => 'Generated title'),
    saveChat: vi.fn(),
    renameChat: vi.fn(),
    loadChat: vi.fn(async () => null),
    navigateTo: vi.fn(),
    notifyError: vi.fn(),
    emptyMessageError: () => 'Empty',
    chatNotFoundError: () => 'Missing',
    messageTooLongError: () => 'Too long',
    noModelError: () => 'No model',
    createId: () => 'new-id',
    nowMs: () => 1_776_816_000_000,
    saveSessionState: vi.fn(),
    getLastChatId: () => null,
    getChatModel: () => ({ id: 'model', budgetCharacters: 1000 }),
  }
  return { state, deps }
}

describe('chat model boundaries', () => {
  it('serializes writes and continues after a failed save', async () => {
    const { state, deps } = fixture()
    state.currentChatParams.value = { id: 'chat' }
    let release!: () => void
    const blocked = new Promise<void>((resolve) => {
      release = resolve
    })
    deps.saveChat = vi
      .fn()
      .mockImplementationOnce(() =>
        blocked.then(() => {
          throw new Error('Save failed')
        })
      )
      .mockResolvedValueOnce(undefined)
    const queue = createChatPersistenceQueue(deps, state)
    const first = queue.persist([{ role: 'user', content: 'First' }])
    const second = queue.persist([{ role: 'user', content: 'Second' }])
    await Promise.resolve()
    expect(deps.saveChat).toHaveBeenCalledTimes(1)
    release()
    expect(await first).toBe(false)
    expect(await second).toBe(true)
    await queue.whenSaved()
    expect(deps.saveChat).toHaveBeenCalledTimes(2)
  })

  it('does not apply a title after cancellation even if the provider resolves', async () => {
    const { state, deps } = fixture()
    state.currentChatParams.value = { id: 'chat', title: 'Question' }
    state.messages.value = [
      { role: 'user', content: 'Question' },
      { role: 'assistant', content: 'Answer' },
    ]
    let release!: (title: string) => void
    deps.generateChatTitle = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          release = resolve
        })
    )
    const title = createChatTitleController(deps, state)
    const pending = title.maybeGenerateTitle('model')
    title.cancel()
    release('Late title')
    await pending
    expect(state.currentChatParams.value.title).toBe('Question')
    expect(deps.renameChat).not.toHaveBeenCalled()
  })

  it('prepares a request without changing the current conversation', () => {
    const { state, deps } = fixture()
    state.messages.value = [
      { role: 'user', content: 'Earlier' },
      { role: 'assistant', content: 'Answer' },
    ]
    const before = [...state.messages.value]
    const request = prepareGenerationRequest(deps, state, 'Next', [], [])
    expect(request?.prevMessages).toEqual(before)
    expect(state.messages.value).toEqual(before)
    expect(
      prepareGenerationRequest(deps, state, 'x'.repeat(1001), [], [])
    ).toBeNull()
    expect(state.messages.value).toEqual(before)
  })

  it('ignores late chunks and completion after stopping generation', async () => {
    const { state, deps } = fixture()
    let release!: (answer: string) => void
    let chunk!: (text: string) => void
    deps.sendChatMessage = vi.fn(
      (_message, _history, _instructions, options) => {
        chunk = (text) => streamChunk(options, text)
        return new Promise<ChatToolLoopState>((resolve) => {
          release = (answer) => resolve(chatAnswer(answer))
        })
      }
    )
    const persist = vi.fn(async () => true)
    const cancelTitle = vi.fn()
    const generation = createChatGenerationModel(
      deps,
      state,
      persist,
      vi.fn(),
      cancelTitle
    )
    const pending = generation.sendMessage('Question')
    generation.stopGeneration()
    chunk('Late chunk')
    release('Late answer')
    expect(await pending).toBe('')
    expect(state.messages.value).toEqual([
      { role: 'user', content: 'Question', status: 'stopped' },
    ])
    expect(cancelTitle).toHaveBeenCalledOnce()
  })

  it('invalidates a pending open when a new session starts', async () => {
    const { state, deps } = fixture()
    let release!: (chat: null) => void
    deps.loadChat = vi.fn(
      () =>
        new Promise<null>((resolve) => {
          release = resolve
        })
    )
    const halt = vi.fn()
    const session = createChatSessionModel(
      deps,
      state,
      halt,
      vi.fn(async () => true)
    )
    const pending = session.openChat('old')
    await session.startChat({ title: 'New' })
    release(null)
    expect(await pending).toBe(false)
    expect(state.currentChatParams.value).toEqual({
      id: 'new-id',
      title: 'New',
    })
    expect(deps.notifyError).not.toHaveBeenCalled()
    expect(halt).toHaveBeenCalledWith(true)
  })
})

it('keeps a renamed title when an older snapshot is queued behind the rename', async () => {
  const { state, deps } = fixture()
  state.currentChatParams.value = { id: 'chat', title: 'Old title' }
  let release!: () => void
  deps.saveChat = vi.fn().mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        release = resolve
      })
  )
  const queue = createChatPersistenceQueue(deps, state)
  const first = queue.persist([{ role: 'user', content: 'First' }])
  const rename = queue.renameChat('chat', 'New title')
  const second = queue.persist([{ role: 'user', content: 'Second' }])
  await Promise.resolve()
  expect(deps.renameChat).not.toHaveBeenCalled()
  release()
  await Promise.all([first, rename, second])
  expect(deps.saveChat).toHaveBeenLastCalledWith(
    expect.objectContaining({ title: 'New title' })
  )
  expect(state.currentChatParams.value.title).toBe('New title')
})

it('continues saving with the original title after a failed rename', async () => {
  const { state, deps } = fixture()
  state.currentChatParams.value = { id: 'chat', title: 'Original' }
  deps.renameChat = vi.fn().mockRejectedValue(new Error('Disk full'))
  const queue = createChatPersistenceQueue(deps, state)
  const rename = queue.renameChat('chat', 'Rejected')
  const save = queue.persist([{ role: 'user', content: 'Question' }])
  await expect(rename).rejects.toThrow('Disk full')
  expect(await save).toBe(true)
  expect(state.currentChatParams.value.title).toBe('Original')
  expect(deps.saveChat).toHaveBeenCalledWith(
    expect.objectContaining({ title: 'Original' })
  )
})

it('keeps the original session when branch persistence fails', async () => {
  const { state, deps } = fixture()
  state.currentChatParams.value = { id: 'original', title: 'Original' }
  state.messages.value = [{ role: 'user', content: 'Question' }]
  const session = createChatSessionModel(
    deps,
    state,
    vi.fn(),
    async () => false
  )
  expect(await session.branchChat(0)).toBe(false)
  expect(state.currentChatParams.value.id).toBe('original')
  expect(state.messages.value).toEqual([{ role: 'user', content: 'Question' }])
  expect(deps.saveSessionState).not.toHaveBeenCalled()
  expect(deps.navigateTo).not.toHaveBeenCalled()
})

it('does not replace a newer session after a branch finishes saving', async () => {
  const { state, deps } = fixture()
  state.currentChatParams.value = { id: 'original', title: 'Original' }
  state.messages.value = [{ role: 'user', content: 'Question' }]
  let release!: (saved: boolean) => void
  const session = createChatSessionModel(
    deps,
    state,
    vi.fn(),
    () =>
      new Promise<boolean>((resolve) => {
        release = resolve
      })
  )
  const pending = session.branchChat(0)
  await session.startChat({ title: 'New session' })
  release(true)
  expect(await pending).toBe(false)
  expect(state.currentChatParams.value.title).toBe('New session')
  expect(deps.saveSessionState).not.toHaveBeenCalled()
})

it('uses the injected localized title when saving a branch', async () => {
  const { state, deps } = fixture()
  state.currentChatParams.value = { id: 'original', title: 'Original' }
  state.messages.value = [{ role: 'user', content: 'Question' }]
  deps.branchTitle = vi.fn((title) => `Localized: ${title}`)
  const persist = vi.fn(async () => true)
  const session = createChatSessionModel(deps, state, vi.fn(), persist)
  expect(await session.branchChat(0)).toBe(true)
  expect(persist).toHaveBeenCalledWith(
    state.messages.value,
    expect.objectContaining({ title: 'Localized: Original' })
  )
})

it('keeps the draft title when persisting a generated title fails', async () => {
  const { state, deps } = fixture()
  state.currentChatParams.value = { id: 'chat', title: 'Question' }
  state.messages.value = [
    { role: 'user', content: 'Question' },
    { role: 'assistant', content: 'Answer' },
  ]
  deps.renameChat = vi.fn().mockRejectedValue(new Error('Disk full'))
  const title = createChatTitleController(deps, state)
  await title.maybeGenerateTitle('model')
  expect(state.currentChatParams.value.title).toBe('Question')
})

it('keeps a new turn sent while a branch is being saved', async () => {
  const { state, deps } = fixture()
  state.currentChatParams.value = { id: 'original', title: 'Original' }
  state.messages.value = [{ role: 'user', content: 'Question' }]
  let release!: (saved: boolean) => void
  const session = createChatSessionModel(
    deps,
    state,
    vi.fn(),
    () =>
      new Promise<boolean>((resolve) => {
        release = resolve
      })
  )
  const pending = session.branchChat(0)
  state.messages.value.push({ role: 'user', content: 'New question' })
  release(true)
  expect(await pending).toBe(false)
  expect(state.currentChatParams.value.id).toBe('original')
  expect(state.messages.value.at(-1)?.content).toBe('New question')
  expect(deps.saveSessionState).not.toHaveBeenCalled()
})
