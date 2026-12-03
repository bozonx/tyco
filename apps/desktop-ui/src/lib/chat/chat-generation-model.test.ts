import { ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import type { ChatMessage } from '@tyco/shared'
import { createChatGenerationModel } from './chat-generation-model'
import type { ChatModelDependencies } from './chat-model-contracts'
import type { ChatState } from './chat-state'
import { chatAnswer, streamChunk } from './testing'
import type { ChatToolLoopState } from '../chat-tools/chat-tool-loop'

type ChatRequestModel = NonNullable<
  ReturnType<ChatModelDependencies['getChatModel']>
>

describe('createChatGenerationModel', () => {
  const createState = (): ChatState => ({
    messages: ref<ChatMessage[]>([]),
    currentChatParams: ref({ id: 'chat-1', title: 'Test' }),
    isGenerating: ref(false),
    error: ref(''),
    isStopped: ref(false),
    omitHistoryImages: ref(false),
    trimmedTurnCount: ref(0),
    lastFailedTurn: ref(null),
  })

  const sampleModel: ChatRequestModel = {
    id: 'gpt-4o',
    canUseImages: true,
    budgetCharacters: 10000,
  }

  const setup = (
    state = createState(),
    model: ChatRequestModel | null = sampleModel
  ) => {
    const deps = {
      sendChatMessage: vi.fn(
        async (
          _msg,
          _history,
          _instructions,
          options?: Parameters<ChatModelDependencies['sendChatMessage']>[3]
        ) => {
          streamChunk(options, 'Hello ')
          streamChunk(options, 'world!')
          return chatAnswer('Hello world!')
        }
      ),
      notifyError: vi.fn(),
      emptyMessageError: vi.fn(() => 'Empty message'),
      createId: vi.fn(() => 'id-1'),
      imageTitle: vi.fn(() => 'Image'),
      saveSessionState: vi.fn(async () => {}),
      formatError: vi.fn((e: unknown) =>
        e instanceof Error ? e.message : String(e)
      ),
      getChatModel: vi.fn(() => model),
      noModelError: vi.fn(() => 'No model'),
      imageModelError: vi.fn(() => 'Image error'),
      messageTooLongError: vi.fn(() => 'Too long'),
      imageOmittedText: vi.fn(() => 'Omitted'),
      getChatInstructions: vi.fn(() => 'Instructions'),
    }
    const persist = vi.fn(async () => true)
    const maybeGenerateTitle = vi.fn(async () => {})
    const cancelTitle = vi.fn()

    const generation = createChatGenerationModel(
      deps,
      state,
      persist,
      maybeGenerateTitle,
      cancelTitle
    )

    return { generation, state, deps, persist, maybeGenerateTitle, cancelTitle }
  }

  describe('sendMessage', () => {
    it('notifies error and exits if message and attachments are empty', async () => {
      const { generation, deps } = setup()
      const res = await generation.sendMessage('   ')
      expect(res).toBe('')
      expect(deps.notifyError).toHaveBeenCalledWith('Empty message')
    })

    it('exits if generation is already in progress', async () => {
      const state = createState()
      state.isGenerating.value = true
      const { generation, deps } = setup(state)
      const res = await generation.sendMessage('Hi')
      expect(res).toBe('')
      expect(deps.sendChatMessage).not.toHaveBeenCalled()
    })

    it('reports error if no model is selected', async () => {
      const { generation, deps } = setup(createState(), null)
      const res = await generation.sendMessage('Hi')
      expect(res).toBe('')
      expect(deps.notifyError).toHaveBeenCalledWith('No model')
    })

    it('streams response chunks, updates messages, persists and triggers title generation', async () => {
      const { generation, state, persist, maybeGenerateTitle } = setup()
      const res = await generation.sendMessage('What is the weather?')

      expect(res).toBe('Hello world!')
      expect(state.messages.value).toHaveLength(2)
      expect(state.messages.value[0]).toMatchObject({
        role: 'user',
        content: 'What is the weather?',
      })
      expect(state.messages.value[1]).toMatchObject({
        role: 'assistant',
        content: 'Hello world!',
      })
      expect(state.isGenerating.value).toBe(false)
      expect(persist).toHaveBeenCalled()
      expect(maybeGenerateTitle).toHaveBeenCalledWith('gpt-4o')
    })

    it('handles stream error gracefully with partial chunks, marks assistant message and records lastFailedTurn', async () => {
      const { generation, state, deps } = setup()
      deps.sendChatMessage.mockImplementationOnce(
        async (
          _msg,
          _hist,
          _inst,
          options?: Parameters<ChatModelDependencies['sendChatMessage']>[3]
        ) => {
          streamChunk(options, 'Partial answer')
          throw new Error('Connection reset')
        }
      )

      const res = await generation.sendMessage('Failing request')
      expect(res).toBe('Partial answer')
      expect(state.error.value).toBe('Connection reset')
      expect(state.lastFailedTurn.value).toMatchObject({
        message: 'Failing request',
      })
      expect(state.messages.value.at(-1)?.status).toBe('failed')
    })

    it('cleans up assistant message when error occurs before any content arrives', async () => {
      const { generation, state, deps, persist } = setup()
      deps.sendChatMessage.mockRejectedValueOnce(new Error('Network error'))

      const res = await generation.sendMessage('No-chunk request')
      expect(res).toBe('')
      expect(state.error.value).toBe('Network error')
      expect(state.lastFailedTurn.value).toMatchObject({
        message: 'No-chunk request',
      })
      expect(
        state.messages.value.find((m) => m.role === 'assistant')
      ).toBeUndefined()
      expect(persist).toHaveBeenLastCalledWith([
        expect.objectContaining({ role: 'user', status: 'failed' }),
      ])
    })

    it('checkpoints a streamed answer independently of its final state', async () => {
      vi.useFakeTimers()
      try {
        const { generation, deps, persist } = setup()
        let complete!: (answer: ChatToolLoopState) => void
        deps.sendChatMessage.mockImplementationOnce(
          async (_msg, _hist, _instructions, options) => {
            streamChunk(options, 'Unfinished text')
            return new Promise((resolve) => {
              complete = resolve
            })
          }
        )
        const turn = generation.sendMessage('Question')
        expect(persist).toHaveBeenCalledWith([
          expect.objectContaining({ role: 'user', status: 'interrupted' }),
        ])
        await vi.advanceTimersByTimeAsync(5_000)
        const checkpoint = persist.mock.lastCall
        expect(checkpoint).toEqual([
          [
            expect.objectContaining({ role: 'user' }),
            expect.objectContaining({
              role: 'assistant',
              content: 'Unfinished text',
              status: 'interrupted',
            }),
          ],
        ])
        generation.stopGeneration()
        complete(chatAnswer('Late response'))
        await turn
        expect(persist).toHaveBeenLastCalledWith([
          expect.objectContaining({ role: 'user' }),
          expect.objectContaining({
            role: 'assistant',
            content: 'Unfinished text',
            status: 'stopped',
          }),
        ])
        expect(checkpoint).toEqual([
          [
            expect.objectContaining({ role: 'user' }),
            expect.objectContaining({ status: 'interrupted' }),
          ],
        ])
      } finally {
        vi.useRealTimers()
      }
    })
  })

  describe('halt and stopGeneration', () => {
    it('aborts active generation, stops stream and updates status', async () => {
      const { generation, state, cancelTitle, persist } = setup()
      state.isGenerating.value = true
      state.messages.value = [
        { role: 'user', content: 'Tell me a story' },
        { role: 'assistant', content: 'Once upon a time' },
      ]

      generation.halt(true)
      expect(cancelTitle).toHaveBeenCalled()
      expect(state.isGenerating.value).toBe(false)
      expect(state.isStopped.value).toBe(true)
      expect(state.messages.value.at(-1)?.status).toBe('stopped')
      expect(persist).toHaveBeenCalled()
    })
  })

  describe('retryLastTurn and regenerateMessage', () => {
    it('does nothing if no failed turn is recorded', async () => {
      const { generation, deps } = setup()
      const res = await generation.retryLastTurn()
      expect(res).toBe('')
      expect(deps.sendChatMessage).not.toHaveBeenCalled()
    })

    it('retries sending the failed turn message', async () => {
      const state = createState()
      state.lastFailedTurn.value = {
        message: 'Previous question',
        attachments: [],
        images: [],
      }
      state.messages.value = [{ role: 'user', content: 'Previous question' }]
      const { generation } = setup(state)

      const res = await generation.retryLastTurn()
      expect(res).toBe('Hello world!')
      expect(state.lastFailedTurn.value).toBeNull()
    })

    it('regenerates assistant message from the preceding user prompt', async () => {
      const state = createState()
      state.messages.value = [
        { role: 'user', content: 'Generate code' },
        { role: 'assistant', content: 'Old code' },
      ]
      const { generation } = setup(state)

      const res = await generation.regenerateMessage(1)
      expect(res).toBe('Hello world!')
      expect(state.messages.value[1].content).toBe('Hello world!')
    })

    it('keeps the stored later turns until a regenerated answer arrives', async () => {
      const state = createState()
      state.messages.value = [
        { role: 'user', content: 'First' },
        { role: 'assistant', content: 'Old' },
        { role: 'user', content: 'Second' },
        { role: 'assistant', content: 'Later' },
      ]
      const { generation, deps, persist } = setup(state)
      deps.sendChatMessage.mockRejectedValueOnce(new Error('offline'))

      expect(await generation.regenerateMessage(1)).toBe('')
      expect(persist).not.toHaveBeenCalled()
      expect(state.messages.value).toHaveLength(4)
      expect(deps.notifyError).toHaveBeenCalledWith('offline')

      expect(await generation.regenerateMessage(1)).toBe('Hello world!')
      expect(persist).toHaveBeenCalledTimes(1)
      expect(persist).toHaveBeenCalledWith([
        expect.objectContaining({ content: 'First' }),
        expect.objectContaining({ content: 'Hello world!' }),
      ])
    })
  })

  describe('turn preparation and regeneration stops', () => {
    const waitForStop = (signal?: AbortSignal) =>
      new Promise<ChatToolLoopState>((_, reject) =>
        signal?.addEventListener('abort', () => reject(new Error('aborted')))
      )

    it('restores the later turns when a regeneration is stopped before any answer', async () => {
      const state = createState()
      const original: ChatMessage[] = [
        { role: 'user', content: 'First' },
        { role: 'assistant', content: 'Old' },
        { role: 'user', content: 'Second' },
        { role: 'assistant', content: 'Later' },
      ]
      state.messages.value = [...original]
      const { generation, deps, persist } = setup(state)
      deps.sendChatMessage.mockImplementationOnce(async (_m, _h, _i, options) =>
        waitForStop(options?.signal)
      )

      const pending = generation.regenerateMessage(1)
      await vi.waitFor(() => expect(state.isGenerating.value).toBe(true))
      generation.stopGeneration()

      expect(await pending).toBe('')
      expect(state.messages.value).toEqual(original)
      expect(state.isStopped.value).toBe(false)
      expect(state.lastFailedTurn.value).toBeNull()
      expect(persist).not.toHaveBeenCalled()
    })

    it('keeps a partial regenerated answer once stopped: it is stored', async () => {
      const state = createState()
      state.messages.value = [
        { role: 'user', content: 'First' },
        { role: 'assistant', content: 'Old' },
        { role: 'user', content: 'Second' },
        { role: 'assistant', content: 'Later' },
      ]
      const { generation, deps, persist } = setup(state)
      deps.sendChatMessage.mockImplementationOnce(
        async (_m, _h, _i, options) => {
          streamChunk(options, 'Part')
          return waitForStop(options?.signal)
        }
      )

      const pending = generation.regenerateMessage(1)
      await vi.waitFor(() =>
        expect(state.messages.value.at(-1)?.content).toBe('Part')
      )
      generation.stopGeneration()
      await pending

      expect(state.messages.value.map((m) => m.content)).toEqual([
        'First',
        'Part',
      ])
      expect(persist).toHaveBeenCalledTimes(1)
    })

    it('prepares the turn before measuring it, and tells when the question is taken', async () => {
      const state = createState()
      const { generation, deps } = setup(state)
      const order: string[] = []
      const withPreparation = createChatGenerationModel(
        {
          ...deps,
          prepareTurn: async () => {
            order.push('prepare')
          },
          getChatModel: () => {
            order.push('measure')
            return sampleModel
          },
        },
        state,
        vi.fn(async () => true),
        vi.fn(async () => {}),
        vi.fn()
      )
      void generation

      await withPreparation.sendMessage('Hi', [], [], {
        onAccepted: () => order.push('accepted'),
      })

      expect(order).toEqual(['prepare', 'measure', 'accepted'])
    })

    it('refuses a second turn while the first one is preparing', async () => {
      const state = createState()
      const { deps } = setup(state)
      let finishPreparing = () => {}
      const generation = createChatGenerationModel(
        {
          ...deps,
          prepareTurn: () =>
            new Promise<void>((resolve) => (finishPreparing = resolve)),
        },
        state,
        vi.fn(async () => true),
        vi.fn(async () => {}),
        vi.fn()
      )

      const first = generation.sendMessage('One')
      expect(await generation.sendMessage('Two')).toBe('')
      finishPreparing()
      expect(await first).toBe('Hello world!')
      expect(deps.sendChatMessage).toHaveBeenCalledTimes(1)
    })

    it('does not accept a question it rejects', async () => {
      const { generation } = setup(createState(), null)
      const onAccepted = vi.fn()
      await generation.sendMessage('Hi', [], [], { onAccepted })
      expect(onAccepted).not.toHaveBeenCalled()
    })
  })

  describe('tool steps', () => {
    const waitingCall: ChatToolLoopState = {
      content: 'Let me check.',
      parts: [
        { type: 'text', text: 'Let me check.' },
        {
          type: 'tool-call',
          toolCallId: 'c1',
          toolName: 'now',
          input: {},
          state: 'awaiting-approval',
          approvalId: 'a1',
        },
      ],
    }

    it('keeps the steps of an answer and none of a plain one', async () => {
      const { generation, state, deps, persist } = setup()
      const answer: ChatToolLoopState = {
        content: 'It is noon.',
        parts: [
          {
            type: 'tool-call',
            toolCallId: 'c1',
            toolName: 'now',
            input: {},
            state: 'done',
          },
          {
            type: 'tool-result',
            toolCallId: 'c1',
            toolName: 'now',
            output: '12:00',
          },
          { type: 'text', text: 'It is noon.' },
        ],
      }
      deps.sendChatMessage.mockImplementationOnce(
        async (_m, _h, _i, options) => {
          options?.onUpdate(answer)
          return answer
        }
      )

      await generation.sendMessage('Time?')

      expect(state.messages.value.at(-1)).toEqual({
        role: 'assistant',
        content: 'It is noon.',
        parts: answer.parts,
      })
      expect(persist).toHaveBeenLastCalledWith(state.messages.value)

      await generation.sendMessage('Thanks')
      expect(state.messages.value.at(-1)).toEqual({
        role: 'assistant',
        content: 'Hello world!',
      })
    })

    it('closes a call that waited for approval when stopped', async () => {
      const { generation, state, deps, persist } = setup()
      let finish!: () => void
      deps.sendChatMessage.mockImplementationOnce(
        (_m, _h, _i, options) =>
          new Promise((resolve) => {
            options?.onUpdate(structuredClone(waitingCall))
            finish = () => resolve(waitingCall)
          })
      )

      const pending = generation.sendMessage('Time?')
      await vi.waitFor(() =>
        expect(state.messages.value.at(-1)?.parts).toHaveLength(2)
      )
      generation.stopGeneration()
      finish()
      await pending

      expect(state.messages.value.at(-1)).toMatchObject({
        status: 'stopped',
        parts: [{ type: 'text' }, { type: 'tool-call', state: 'denied' }],
      })
      expect(state.messages.value.at(-1)?.parts?.[1]).not.toHaveProperty(
        'approvalId'
      )
      expect(persist).toHaveBeenCalled()
    })

    it('keeps an answer that has steps but no text yet when it fails', async () => {
      const { generation, state, deps } = setup()
      const onlyCall: ChatToolLoopState = {
        content: '',
        parts: [waitingCall.parts[1]],
      }
      deps.sendChatMessage.mockImplementationOnce(
        async (_m, _h, _i, options) => {
          options?.onUpdate(structuredClone(onlyCall))
          throw new Error('Network error')
        }
      )

      await generation.sendMessage('Time?')

      expect(state.messages.value).toHaveLength(2)
      expect(state.messages.value.at(-1)).toMatchObject({
        status: 'failed',
        parts: [{ type: 'tool-call', state: 'denied' }],
      })
    })
  })
})
