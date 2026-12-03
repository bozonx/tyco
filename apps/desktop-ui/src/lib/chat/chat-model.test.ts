import { describe, expect, it, vi } from 'vitest'

import { APP_ROUTES } from '../navigation/routes'
import { type ChatModelDependencies, createChatModel } from './chat-model'
import { chatAnswer, streamChunk } from './testing'
import type { ChatToolLoopState } from '../chat-tools/chat-tool-loop'

function createDeps(
  overrides: Partial<ChatModelDependencies> = {}
): ChatModelDependencies {
  return {
    sendChatMessage: vi.fn(async () => chatAnswer('Assistant reply')),
    generateChatTitle: vi.fn(async () => ''),
    saveChat: vi.fn(),
    renameChat: vi.fn(),
    loadChat: vi.fn(async () => null),
    navigateTo: vi.fn(),
    notifyError: vi.fn(),
    emptyMessageError: () => 'No text selected',
    chatNotFoundError: () => 'Chat not found',
    branchTitle: (title) => `${title} (branch)`,
    messageTooLongError: () => 'Message too long',
    noModelError: () => 'No model',
    createId: vi.fn(() => 'chat-id-1'),
    nowMs: vi.fn(() => 1_776_816_000_000),
    saveSessionState: vi.fn(),
    getLastChatId: vi.fn(() => null),
    getChatModel: vi.fn(() => ({ id: 'model-1', budgetCharacters: 100_000 })),
    ...overrides,
  }
}

describe('chat-model', () => {
  it('rejects empty messages and notifies the user', async () => {
    const deps = createDeps()
    const store = createChatModel(deps)

    const result = await store.sendMessage('   ')

    expect(result).toBe('')
    expect(deps.notifyError).toHaveBeenCalledWith('No text selected')
    expect(deps.sendChatMessage).not.toHaveBeenCalled()
  })

  it('sends a message, appends assistant response, and saves history', async () => {
    const deps = createDeps()
    const store = createChatModel(deps)
    store.currentChatParams.value = {
      id: 'chat-id-1',
      title: 'Hello',
      attachments: [{ text: 'file-a' }],
    }

    const result = await store.sendMessage('Hello', [{ text: 'file-a' }])

    expect(result).toBe('Assistant reply')
    expect(store.messages.value).toHaveLength(2)
    expect(store.messages.value[0]?.role).toBe('user')
    expect(store.messages.value[1]?.role).toBe('assistant')
    expect(deps.sendChatMessage).toHaveBeenCalledOnce()
    // the question first, then the whole turn
    expect(deps.saveChat).toHaveBeenCalledTimes(2)
    expect(deps.saveChat).toHaveBeenLastCalledWith(
      expect.objectContaining({
        title: 'Hello',
        messages: [
          { role: 'user', content: 'Hello', attachments: [{ text: 'file-a' }] },
          { role: 'assistant', content: 'Assistant reply' },
        ],
      })
    )
    expect(store.currentChatParams.value.attachments).toEqual([])
  })

  it('adds developer instructions from the first message', async () => {
    const deps = createDeps()
    const store = createChatModel(deps)

    await store.sendMessage('First question')

    expect(deps.sendChatMessage).toHaveBeenCalledWith(
      'First question',
      expect.any(Array),
      expect.any(String),
      expect.objectContaining({
        modelId: 'model-1',
        signal: expect.any(AbortSignal),
        onUpdate: expect.any(Function),
      })
    )
  })

  it('persists the complete chat state after follow-up messages', async () => {
    const deps = createDeps()
    const store = createChatModel(deps)
    store.currentChatParams.value = { id: 'chat-id-1', title: 'First question' }
    store.messages.value = [
      { role: 'user', content: 'First question' },
      { role: 'assistant', content: 'First answer' },
    ]

    await store.sendMessage('Second question')

    expect(deps.saveChat).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'chat-id-1',
        messages: [
          { role: 'user', content: 'First question' },
          { role: 'assistant', content: 'First answer' },
          { role: 'user', content: 'Second question' },
          { role: 'assistant', content: 'Assistant reply' },
        ],
      })
    )
  })

  it('updates assistant content from streamed chunks', async () => {
    const deps = createDeps({
      sendChatMessage: vi.fn(
        async (_message, _prevMessages, _devInstructions, options) => {
          streamChunk(options, 'Hello')
          streamChunk(options, '!')
          return chatAnswer('Hello!')
        }
      ),
    })
    const store = createChatModel(deps)

    const result = await store.sendMessage('Hi')

    expect(result).toBe('Hello!')
    expect(store.messages.value).toHaveLength(2)
    expect(store.messages.value[1]?.content).toBe('Hello!')
  })

  it('starts a chat with generated id and navigates to chat page', async () => {
    const deps = createDeps()
    const store = createChatModel(deps)

    await store.startChat({ attachments: [{ text: 'context' }] })

    expect(store.currentChatParams.value).toEqual({
      attachments: [{ text: 'context' }],
      id: 'chat-id-1',
    })
    expect(deps.navigateTo).toHaveBeenCalledWith(APP_ROUTES.CHAT.path)
  })

  it('keeps an empty response turn available for retry', async () => {
    const deps = createDeps({
      sendChatMessage: vi.fn(async () => chatAnswer('')),
    })
    const store = createChatModel(deps)

    const result = await store.sendMessage('Hello')

    expect(result).toBe('')
    expect(store.messages.value).toEqual([
      { role: 'user', content: 'Hello', status: 'failed' },
    ])
    expect(store.error.value).toBeTruthy()
    expect(store.lastFailedTurn.value?.message).toBe('Hello')
    vi.mocked(deps.sendChatMessage).mockResolvedValueOnce(
      chatAnswer('Recovered')
    )
    await store.retryLastTurn()
    expect(store.messages.value).toHaveLength(2)
    expect(store.messages.value[1]?.content).toBe('Recovered')
  })

  it('keeps a failed user turn and retries it', async () => {
    const sendChatMessage = vi
      .fn()
      .mockRejectedValueOnce(new Error('Provider unavailable'))
      .mockResolvedValueOnce(chatAnswer('Recovered answer'))
    const store = createChatModel(createDeps({ sendChatMessage }))

    await store.sendMessage('Keep this question')

    expect(store.messages.value).toEqual([
      { role: 'user', content: 'Keep this question', status: 'failed' },
    ])
    expect(store.error.value).toBe('Provider unavailable')

    await store.retryLastTurn()

    expect(store.messages.value.at(-1)?.content).toBe('Recovered answer')
    expect(store.error.value).toBe('')
  })

  it('marks an interrupted partial response and can retry the turn', async () => {
    const sendChatMessage = vi
      .fn()
      .mockImplementationOnce(
        async (_message, _previous, _instructions, options) => {
          streamChunk(options, 'Partial')
          throw new Error('Stream interrupted')
        }
      )
      .mockResolvedValueOnce(chatAnswer('Complete answer'))
    const store = createChatModel(createDeps({ sendChatMessage }))

    await store.sendMessage('Question')
    expect(store.messages.value.at(-1)).toMatchObject({
      content: 'Partial',
      status: 'failed',
    })

    await store.retryLastTurn()
    expect(store.messages.value).toEqual([
      { role: 'user', content: 'Question' },
      { role: 'assistant', content: 'Complete answer' },
    ])
  })

  it('regenerates an assistant turn from its user message', async () => {
    const store = createChatModel(createDeps())
    store.messages.value = [
      { role: 'user', content: 'Question' },
      { role: 'assistant', content: 'Old answer' },
    ]

    await store.regenerateMessage(1)

    expect(store.messages.value).toEqual([
      { role: 'user', content: 'Question' },
      { role: 'assistant', content: 'Assistant reply' },
    ])
  })

  it('opens a stored chat and navigates to chat page', async () => {
    const deps = createDeps({
      loadChat: vi.fn(async () => ({
        id: 'chat-7',
        title: 'Saved prompt',
        lastMessageAt: 1_776_816_000_000,
        messages: [
          { role: 'user' as const, content: 'Saved prompt' },
          { role: 'assistant' as const, content: 'Saved reply' },
        ],
      })),
    })
    const store = createChatModel(deps)

    await store.openChat('chat-7')

    expect(store.currentChatParams.value).toEqual({
      id: 'chat-7',
      title: 'Saved prompt',
      attachments: [],
    })
    expect(store.messages.value).toEqual([
      { role: 'user', content: 'Saved prompt' },
      { role: 'assistant', content: 'Saved reply' },
    ])
    expect(deps.navigateTo).toHaveBeenCalledWith(APP_ROUTES.CHAT.path)
  })

  it('adds and removes attachments', () => {
    const deps = createDeps()
    const store = createChatModel(deps)

    store.addAttachment({ text: 'attachment 1' })
    store.addAttachment({ text: 'attachment 2' })
    store.addAttachment({ text: 'attachment 1' }) // duplicate should not be added
    store.addAttachment({ text: '   ' }) // empty should be ignored

    expect(store.currentChatParams.value.attachments).toEqual([
      { text: 'attachment 1' },
      { text: 'attachment 2' },
    ])

    store.removeAttachment(0)
    expect(store.currentChatParams.value.attachments).toEqual([
      { text: 'attachment 2' },
    ])

    store.removeAttachment(5) // invalid index does nothing
    expect(store.currentChatParams.value.attachments).toEqual([
      { text: 'attachment 2' },
    ])
  })

  it('ignores a late answer after starting another chat', async () => {
    let resolveRequest!: (value: string) => void
    const sendChatMessage = vi.fn(
      () =>
        new Promise<ChatToolLoopState>(
          (resolve) => (resolveRequest = (text) => resolve(chatAnswer(text)))
        )
    )
    const deps = createDeps({ sendChatMessage })
    const store = createChatModel(deps)

    const pending = store.sendMessage('Old chat')
    await store.startChat({})
    resolveRequest('Late answer')
    await pending

    expect(store.messages.value).toEqual([])
    expect(deps.saveChat).toHaveBeenCalledTimes(2)
    expect(deps.saveChat).toHaveBeenLastCalledWith(
      expect.objectContaining({
        messages: [{ role: 'user', content: 'Old chat', status: 'stopped' }],
      })
    )
  })

  it('reserves context space for the current message', async () => {
    const deps = createDeps({
      getChatModel: () => ({ id: 'model-1', budgetCharacters: 20 }),
    })
    const store = createChatModel(deps)
    store.messages.value = [
      { role: 'user', content: '1234567890' },
      { role: 'assistant', content: '1234567890' },
    ]

    await store.sendMessage('1234567890')

    expect(deps.sendChatMessage).toHaveBeenCalledWith(
      '1234567890',
      [],
      expect.any(String),
      expect.any(Object)
    )
  })

  it('keeps an in-memory answer when persistence fails', async () => {
    const deps = createDeps({
      saveChat: vi.fn().mockRejectedValue(new Error('Disk full')),
    })
    const store = createChatModel(deps)

    await expect(store.sendMessage('Hello')).resolves.toBe('Assistant reply')
    expect(store.messages.value.at(-1)?.content).toBe('Assistant reply')
    expect(deps.saveSessionState).not.toHaveBeenCalled()
    expect(deps.generateChatTitle).not.toHaveBeenCalled()
  })

  it('refuses to send without a model', async () => {
    const deps = createDeps({ getChatModel: () => null })
    const store = createChatModel(deps)

    await expect(store.sendMessage('Hello')).resolves.toBe('')
    expect(deps.notifyError).toHaveBeenCalledWith('No model')
    expect(deps.sendChatMessage).not.toHaveBeenCalled()
  })

  it('gives a new chat a draft title, then a generated one', async () => {
    const deps = createDeps({
      generateChatTitle: vi.fn(async () => 'Greeting'),
    })
    const store = createChatModel(deps)

    await store.sendMessage('Hello there')
    expect(deps.saveChat).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Hello there' })
    )
    await vi.waitFor(() =>
      expect(deps.renameChat).toHaveBeenCalledWith('chat-id-1', 'Greeting', {
        silent: true,
      })
    )
    expect(deps.generateChatTitle).toHaveBeenCalledWith(
      'Hello there',
      'Assistant reply',
      'model-1',
      expect.any(AbortSignal)
    )
    expect(store.currentChatParams.value.title).toBe('Greeting')

    await store.sendMessage('And more')
    expect(deps.generateChatTitle).toHaveBeenCalledOnce()
  })

  it('keeps a title the user gave while it was being generated', async () => {
    let resolveTitle!: (title: string) => void
    const deps = createDeps({
      generateChatTitle: vi.fn(
        () => new Promise<string>((resolve) => (resolveTitle = resolve))
      ),
    })
    const store = createChatModel(deps)

    await store.sendMessage('Hello there')
    await vi.waitFor(() => expect(deps.generateChatTitle).toHaveBeenCalled())
    await store.renameChat('chat-id-1', 'Mine')
    resolveTitle('Greeting')
    await Promise.resolve()

    expect(store.currentChatParams.value.title).toBe('Mine')
    expect(deps.renameChat).toHaveBeenCalledExactlyOnceWith(
      'chat-id-1',
      'Mine',
      undefined
    )
  })

  it('writes the question even when no answer comes', async () => {
    const deps = createDeps({
      sendChatMessage: vi.fn().mockRejectedValue(new Error('Offline')),
    })
    const store = createChatModel(deps)

    await store.sendMessage('Hello')
    await store.whenSaved()

    expect(deps.saveChat).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Hello',
        messages: [{ role: 'user', content: 'Hello', status: 'failed' }],
      })
    )
  })

  it('sends a failed turn again with its context', async () => {
    const sendChatMessage = vi
      .fn()
      .mockRejectedValueOnce(new Error('Offline'))
      .mockResolvedValueOnce(chatAnswer('Answer'))
    const store = createChatModel(createDeps({ sendChatMessage }))

    await store.sendMessage('Question', [{ text: 'context' }])
    await store.sendMessage('Question')

    expect(store.messages.value[0]).toEqual({
      role: 'user',
      content: 'Question',
      attachments: [{ text: 'context' }],
    })
    expect(store.messages.value).toHaveLength(2)
  })

  it('does not touch the chat when a new one starts without an answer running', async () => {
    const deps = createDeps()
    const store = createChatModel(deps)
    await store.sendMessage('Hello')
    await store.whenSaved()
    vi.mocked(deps.saveChat).mockClear()

    await store.startChat({})

    expect(deps.saveChat).not.toHaveBeenCalled()
  })

  it('gives a text to the empty current chat, to a new one otherwise', async () => {
    let id = 0
    const deps = createDeps({ createId: () => `chat-${++id}` })
    const store = createChatModel(deps)
    await store.startChat({})

    await store.attachToChat({ text: 'first' })
    expect(store.currentChatParams.value).toMatchObject({
      id: 'chat-1',
      attachments: [{ text: 'first' }],
    })

    await store.sendMessage('Question', [{ text: 'first' }])
    await store.attachToChat({ text: 'second' })
    expect(store.messages.value).toEqual([])
    expect(store.currentChatParams.value).toMatchObject({
      id: 'chat-2',
      attachments: [{ text: 'second' }],
    })
  })

  it('abandons a chat without writing it again', async () => {
    let resolveRequest!: (value: string) => void
    const deps = createDeps({
      sendChatMessage: vi.fn(
        async (_message, _previous, _instructions, options) => {
          streamChunk(options, 'Part')
          return new Promise<ChatToolLoopState>(
            (resolve) => (resolveRequest = (text) => resolve(chatAnswer(text)))
          )
        }
      ),
    })
    const store = createChatModel(deps)
    const pending = store.sendMessage('Hello')
    await store.whenSaved()
    vi.mocked(deps.saveChat).mockClear()

    store.abandonChat()
    resolveRequest('Part and more')
    await pending
    await store.whenSaved()

    expect(store.messages.value).toEqual([])
    expect(deps.saveChat).not.toHaveBeenCalled()
  })

  it('opens a new chat when the last one is gone', async () => {
    const deps = createDeps({ getLastChatId: () => 'gone' })
    const store = createChatModel(deps)

    await store.openLastOrNewChat()

    expect(deps.notifyError).not.toHaveBeenCalled()
    expect(store.currentChatParams.value.id).toBe('chat-id-1')
  })

  it('branches a dialogue from a selected message index', async () => {
    let idCounter = 1
    const deps = createDeps({ createId: () => `branch-id-${idCounter++}` })
    const store = createChatModel(deps)
    store.currentChatParams.value = {
      id: 'original-id',
      title: 'Original Title',
      attachments: [],
    }
    store.messages.value = [
      { role: 'user', content: 'Turn 1' },
      { role: 'assistant', content: 'Reply 1' },
      { role: 'user', content: 'Turn 2' },
      { role: 'assistant', content: 'Reply 2' },
    ]

    const branched = await store.branchChat(1)

    expect(branched).toBe(true)
    expect(store.currentChatParams.value.id).toBe('branch-id-1')
    expect(store.currentChatParams.value.title).toBe('Original Title (branch)')
    expect(store.messages.value).toHaveLength(2)
    expect(store.messages.value[0]?.content).toBe('Turn 1')
    expect(store.messages.value[1]?.content).toBe('Reply 1')
    expect(deps.saveChat).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'branch-id-1',
        title: 'Original Title (branch)',
        messages: expect.arrayContaining([
          expect.objectContaining({ content: 'Turn 1' }),
          expect.objectContaining({ content: 'Reply 1' }),
        ]),
      })
    )
    expect(deps.saveSessionState).toHaveBeenCalledWith({
      lastChatId: 'branch-id-1',
    })
    expect(deps.navigateTo).toHaveBeenCalledWith(APP_ROUTES.CHAT.path)
  })
  it.each(['', 'Partial'])(
    'stops a reply with %j content and lets the user retry',
    async (partial) => {
      let resolve!: (text: string) => void
      let options!: Parameters<ChatModelDependencies['sendChatMessage']>[3]
      const send = vi
        .fn<ChatModelDependencies['sendChatMessage']>()
        .mockImplementationOnce((_text, _previous, _instructions, input) => {
          options = input
          return new Promise((done) => {
            resolve = (text) => done(chatAnswer(text))
          })
        })
        .mockResolvedValue(chatAnswer('Complete'))
      const store = createChatModel(createDeps({ sendChatMessage: send }))
      const pending = store.sendMessage('Question')
      if (partial) streamChunk(options, partial)
      store.stopGeneration()
      expect(options.signal?.aborted).toBe(true)
      expect(store.isGenerating.value).toBe(false)
      expect(store.isStopped.value).toBe(true)
      streamChunk(options, 'Late')
      resolve('Late')
      await pending
      expect(store.messages.value.at(-1)?.content).toBe(partial || 'Question')
      await store.retryLastTurn()
      expect(store.isStopped.value).toBe(false)
      expect(store.messages.value.map((message) => message.content)).toEqual([
        'Question',
        'Complete',
      ])
    }
  )

  it('does not restore an old regeneration over a newly opened chat', async () => {
    let resolve!: (text: string) => void
    const store = createChatModel(
      createDeps({
        sendChatMessage: () =>
          new Promise((done) => {
            resolve = (text) => done(chatAnswer(text))
          }),
      })
    )
    store.messages.value = [
      { role: 'user', content: 'Old question' },
      { role: 'assistant', content: 'Old answer' },
    ]
    const pending = store.regenerateMessage(1)
    await store.startChat({ title: 'New chat' })
    resolve('Late answer')
    await pending
    expect(store.messages.value).toEqual([])
    expect(store.currentChatParams.value.title).toBe('New chat')
  })
  it('cancels a pending title when leaving the chat and ignores its result', async () => {
    let resolve!: (title: string) => void
    let signal!: AbortSignal
    const deps = createDeps({
      generateChatTitle: (_question, _answer, _model, input) => {
        signal = input!
        return new Promise((done) => {
          resolve = done
        })
      },
    })
    const store = createChatModel(deps)
    await store.sendMessage('First question')
    await vi.waitFor(() => expect(signal).toBeDefined())
    await store.startChat({ title: 'New' })
    expect(signal.aborted).toBe(true)
    resolve('Late title')
    await Promise.resolve()
    expect(deps.renameChat).not.toHaveBeenCalled()
    expect(store.currentChatParams.value.title).toBe('New')
  })
})

describe('image turns', () => {
  const image = {
    id: 'image',
    mediaType: 'image/webp' as const,
    width: 1,
    height: 1,
    size: 3,
  }
  it('accepts an image-only turn and preserves images through retry, regenerate and branch', async () => {
    const send = vi
      .fn()
      .mockRejectedValueOnce(new Error('Offline'))
      .mockResolvedValue(chatAnswer('Answer'))
    const deps = createDeps({
      sendChatMessage: send,
      imageTitle: () => 'Image',
      getChatModel: () => ({
        id: 'vision',
        canUseImages: true,
        budgetCharacters: 100_000,
      }),
    })
    const store = createChatModel(deps)
    await store.sendMessage('', [], [image])
    expect(store.messages.value[0].images).toEqual([image])
    await store.retryLastTurn()
    expect(send.mock.calls[1][0]).toMatchObject({
      role: 'user',
      content: '',
      images: [image],
    })
    await store.regenerateMessage(1)
    expect(send.mock.calls[2][0].images).toEqual([image])
    await store.branchChat(1)
    expect(store.messages.value[0].images).toEqual([image])
    expect(deps.saveChat).toHaveBeenLastCalledWith(
      expect.objectContaining({
        messages: expect.arrayContaining([
          expect.objectContaining({ images: [image] }),
        ]),
      })
    )
  })
  it('rejects text-only models without consuming the draft', async () => {
    const deps = createDeps({ imageModelError: () => 'Vision required' })
    const store = createChatModel(deps)
    store.currentChatParams.value.images = [image]
    await store.sendMessage('', [], [image])
    expect(deps.notifyError).toHaveBeenCalledWith('Vision required')
    expect(store.currentChatParams.value.images).toEqual([image])
    expect(store.messages.value).toEqual([])
  })
  it('accounts for image cost before dispatch', async () => {
    const deps = createDeps({
      getChatModel: () => ({
        id: 'small',
        canUseImages: true,
        budgetCharacters: 1000,
      }),
    })
    const store = createChatModel(deps)
    await store.sendMessage('', [], [image])
    expect(deps.notifyError).toHaveBeenCalledWith('Message too long')
    expect(deps.sendChatMessage).not.toHaveBeenCalled()
  })
})

describe('image retry validation', () => {
  it('keeps the failed turn when the selected model no longer accepts images', async () => {
    let canUseImages = true
    const deps = createDeps({
      sendChatMessage: vi.fn().mockRejectedValue(new Error('Offline')),
      getChatModel: () => ({
        id: 'model',
        canUseImages,
        budgetCharacters: 100_000,
      }),
    })
    const store = createChatModel(deps)
    const image = {
      id: 'image',
      mediaType: 'image/webp' as const,
      width: 1,
      height: 1,
      size: 3,
    }
    await store.sendMessage('', [], [image])
    canUseImages = false
    await store.retryLastTurn()
    expect(store.messages.value).toEqual([
      { role: 'user', content: '', images: [image], status: 'failed' },
    ])
  })
})

describe('file and image context policies', () => {
  const image = {
    id: 'old',
    mediaType: 'image/webp' as const,
    width: 100,
    height: 100,
    size: 100,
  }
  it('sends an attachment-only turn and preserves file metadata in history', async () => {
    const deps = createDeps()
    const store = createChatModel(deps)
    const attachment = {
      text: 'file contents',
      name: 'source.ts',
      mediaType: 'text/plain',
    }
    await store.sendMessage('', [attachment])
    expect(store.messages.value[0].attachments).toEqual([attachment])
    expect(deps.sendChatMessage).toHaveBeenCalledWith(
      { role: 'user', content: '', attachments: [attachment] },
      [],
      expect.anything(),
      expect.anything()
    )
  })
  it('keeps distinct file-only turns after a failed request', async () => {
    const sendChatMessage = vi
      .fn()
      .mockRejectedValueOnce(new Error('Offline'))
      .mockResolvedValueOnce(chatAnswer('Answer'))
    const store = createChatModel(createDeps({ sendChatMessage }))
    const first = { text: 'first', name: 'first.txt' }
    const second = { text: 'second', name: 'second.txt' }

    await store.sendMessage('', [first])
    await store.sendMessage('', [second])

    expect(
      store.messages.value.filter((message) => message.role === 'user')
    ).toEqual([
      { role: 'user', content: '', attachments: [first], status: 'failed' },
      { role: 'user', content: '', attachments: [second] },
    ])
  })

  it('allows text models when old image turns exceed the actual context budget', async () => {
    const deps = createDeps({
      getChatModel: () => ({
        id: 'text',
        canUseImages: false,
        budgetCharacters: 4000,
      }),
    })
    const store = createChatModel(deps)
    store.messages.value = [
      { role: 'user', content: 'old', images: [image] },
      { role: 'assistant', content: 'reply' },
    ]
    await store.sendMessage('new')
    expect(deps.sendChatMessage).toHaveBeenCalled()
    expect(store.trimmedTurnCount.value).toBe(1)
  })
  it('requires explicit consent to omit historical images and leaves history intact', async () => {
    const deps = createDeps({
      imageModelError: () => 'Vision required',
      imageOmittedText: () => '[Images omitted]',
    })
    const store = createChatModel(deps)
    store.messages.value = [
      { role: 'user', content: 'old', images: [image] },
      { role: 'assistant', content: 'reply' },
    ]
    await store.sendMessage('new')
    expect(deps.sendChatMessage).not.toHaveBeenCalled()
    store.omitHistoryImages.value = true
    await store.sendMessage('new')
    expect(deps.sendChatMessage).toHaveBeenCalledWith(
      expect.anything(),
      [
        expect.objectContaining({
          images: [],
          content: 'old\n\n[Images omitted]',
        }),
        { role: 'assistant', content: 'reply' },
      ],
      expect.anything(),
      expect.anything()
    )
    expect(store.messages.value[0].images).toEqual([image])
  })
  it('holds image bytes until a pending history write finishes', async () => {
    let finish!: () => void
    const deps = createDeps({
      getChatModel: () => ({
        id: 'vision',
        canUseImages: true,
        budgetCharacters: 100_000,
      }),
      saveChat: () =>
        new Promise<void>((resolve) => {
          finish = resolve
        }),
      sendChatMessage: () => new Promise(() => {}),
    })
    const store = createChatModel(deps)
    void store.sendMessage('image', [], [image])
    await Promise.resolve()
    expect(store.savingImages.value).toHaveLength(1)
    store.abandonChat()
    expect(store.savingImages.value).toHaveLength(1)
    finish()
    await store.whenSaved()
    expect(store.savingImages.value).toHaveLength(0)
  })

  it('keeps the old answer when a regeneration fails, without a retry that repeats the question', async () => {
    const deps = createDeps({
      sendChatMessage: vi.fn(async () => {
        throw new Error('Provider down')
      }),
    })
    const store = createChatModel(deps)
    store.messages.value = [
      { role: 'user', content: 'Question' },
      { role: 'assistant', content: 'Old answer' },
    ]

    await store.regenerateMessage(1)

    expect(store.messages.value).toEqual([
      { role: 'user', content: 'Question' },
      { role: 'assistant', content: 'Old answer' },
    ])
    expect(store.error.value).toBe('')
    expect(deps.notifyError).toHaveBeenCalledWith('Provider down')
    expect(await store.retryLastTurn()).toBe('')
    expect(store.messages.value).toHaveLength(2)
  })

  it('reports a chat that cannot be loaded and opens a new one instead of the last', async () => {
    const deps = createDeps({
      loadChat: vi.fn(async () => {
        throw new Error('io')
      }),
      chatLoadError: () => 'Load failed',
      getLastChatId: () => 'chat-1',
      createId: vi.fn(() => 'new-chat'),
    })
    const store = createChatModel(deps)

    expect(await store.openChat('chat-1')).toBe(false)
    expect(deps.notifyError).toHaveBeenCalledWith('Load failed')

    await store.openLastOrNewChat()
    expect(store.currentChatParams.value.id).toBe('new-chat')
    expect(deps.navigateTo).toHaveBeenCalledWith(APP_ROUTES.CHAT.path)
  })

  it('opens the chat picked last, whichever loads first', async () => {
    const loads = new Map<string, (chat: unknown) => void>()
    const deps = createDeps({
      loadChat: vi.fn(
        (id: string) =>
          new Promise((resolve) => {
            loads.set(id, resolve as (chat: unknown) => void)
          })
      ) as ChatModelDependencies['loadChat'],
    })
    const store = createChatModel(deps)
    const chat = (id: string) => ({
      id,
      title: id,
      lastMessageAt: 0,
      messages: [{ role: 'user' as const, content: id }],
    })

    const first = store.openChat('a')
    const second = store.openChat('b')
    loads.get('b')!(chat('b'))
    await second
    loads.get('a')!(chat('a'))

    expect(await first).toBe(false)
    expect(store.currentChatParams.value.id).toBe('b')
  })

  it('branches from an answer still coming as it was stopped', async () => {
    const deps = createDeps({
      sendChatMessage: vi.fn(
        (_message, _previous, _instructions, options) =>
          new Promise<ChatToolLoopState>((resolve) => {
            streamChunk(options, 'Partial')
            options.signal?.addEventListener('abort', () =>
              resolve(chatAnswer('Partial'))
            )
          })
      ),
      createId: vi.fn(() => 'chat-id-1'),
    })
    const store = createChatModel(deps)
    const pending = store.sendMessage('Question')
    vi.mocked(deps.createId).mockReturnValue('branch-id')

    expect(await store.branchChat(1)).toBe(true)
    await pending

    expect(store.messages.value).toEqual([
      { role: 'user', content: 'Question' },
      { role: 'assistant', content: 'Partial', status: 'stopped' },
    ])
  })
})

it('sends the configured chat instructions used by request budgeting', async () => {
  const deps = createDeps({
    getChatInstructions: () => 'Configured instructions',
  })
  const store = createChatModel(deps)
  await store.sendMessage('Question')
  expect(deps.sendChatMessage).toHaveBeenCalledWith(
    'Question',
    [],
    'Configured instructions',
    expect.any(Object)
  )
})

it.each(['missing', 'failed'] as const)(
  'preserves a new draft when automatic reopening is superseded (%s)',
  async (outcome) => {
    let finish!: () => void
    const deps = createDeps({
      getLastChatId: () => 'old',
      loadChat: () =>
        new Promise((resolve, reject) => {
          finish = () =>
            outcome === 'missing' ? resolve(null) : reject(new Error('io'))
        }),
    })
    const model = createChatModel(deps)
    const reopening = model.openLastOrNewChat()
    await model.startChat({ attachments: [{ text: 'New draft' }] })
    finish()
    await reopening
    expect(model.currentChatParams.value.attachments).toEqual([
      { text: 'New draft' },
    ])
    expect(deps.createId).toHaveBeenCalledOnce()
  }
)

it('preserves the open conversation while its response is awaiting persistence', async () => {
  let finish!: () => void
  let saveCount = 0
  const deps = createDeps({
    saveChat: () =>
      ++saveCount === 1
        ? new Promise<void>((resolve) => {
            finish = resolve
          })
        : Promise.resolve(),
    loadChat: vi.fn(async () => ({
      id: 'chat-id-1',
      title: 'Old',
      lastMessageAt: 0,
      messages: [],
    })),
  })
  const model = createChatModel(deps)
  const sending = model.sendMessage('Question')
  await vi.waitFor(() => {
    expect(model.isGenerating.value).toBe(false)
    expect(saveCount).toBe(1)
  })
  try {
    expect(await model.openChat('chat-id-1')).toBe(true)
    expect(model.messages.value).toHaveLength(2)
    expect(model.messages.value[1]?.content).toBe('Assistant reply')
    expect(deps.loadChat).not.toHaveBeenCalled()
  } finally {
    finish()
    await sending
  }
})

it('ignores pending loads and new work after disposal', async () => {
  let finish!: (chat: null) => void
  const deps = createDeps({
    getLastChatId: () => 'old',
    loadChat: () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  })
  const model = createChatModel(deps)
  const reopening = model.openLastOrNewChat()
  model.dispose()
  model.dispose()
  finish(null)
  await reopening
  await model.startChat({})
  await model.sendMessage('Late question')
  expect(model.currentChatParams.value).toEqual({})
  expect(deps.navigateTo).not.toHaveBeenCalled()
  expect(deps.saveSessionState).not.toHaveBeenCalled()
  expect(deps.sendChatMessage).not.toHaveBeenCalled()
})

it('does not navigate when disposed during session-state persistence', async () => {
  let finish!: () => void
  const deps = createDeps({
    loadChat: async () => ({
      id: 'old',
      title: 'Old',
      lastMessageAt: 0,
      messages: [],
    }),
    saveSessionState: vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve
        })
    ),
  })
  const model = createChatModel(deps)
  const opening = model.openChat('old')
  await vi.waitFor(() => expect(deps.saveSessionState).toHaveBeenCalledOnce())
  model.dispose()
  finish()
  expect(await opening).toBe(false)
  expect(deps.navigateTo).not.toHaveBeenCalled()
})

it('reloads an idle chat and preserves edits started during an external read', async () => {
  const chat = {
    id: 'shared',
    title: 'Remote title',
    lastMessageAt: 1,
    messages: [{ role: 'user' as const, content: 'Remote message' }],
  }
  const deps = createDeps({ loadChat: vi.fn(async () => chat) })
  const model = createChatModel(deps)
  model.currentChatParams.value = { id: 'shared' }
  await model.reloadExternal()
  expect(model.messages.value).toEqual(chat.messages)
  expect(model.currentChatParams.value.title).toBe('Remote title')

  let resolveRead!: (value: typeof chat) => void
  deps.loadChat = vi.fn(
    () =>
      new Promise<typeof chat>((resolve) => {
        resolveRead = resolve
      })
  )
  const loading = model.reloadExternal()
  model.currentChatParams.value.title = 'Local title'
  resolveRead({ ...chat, title: 'Stale remote title' })
  await loading
  expect(model.currentChatParams.value.title).toBe('Local title')
  model.dispose()
})

it('does not reload a generating chat or a conversation with a failed write', async () => {
  const deps = createDeps({
    saveChat: vi.fn(async () => {
      throw new Error('Disk unavailable')
    }),
  })
  const model = createChatModel(deps)
  model.currentChatParams.value = { id: 'shared' }
  model.isGenerating.value = true
  await model.reloadExternal()
  expect(deps.loadChat).not.toHaveBeenCalled()
  model.isGenerating.value = false
  await model.sendMessage('Keep my unsaved message')
  await model.whenSaved()
  await model.reloadExternal()
  expect(deps.loadChat).not.toHaveBeenCalled()
  expect(model.messages.value[0]?.content).toBe('Keep my unsaved message')
  model.dispose()
})
