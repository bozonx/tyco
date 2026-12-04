import { describe, expect, it, vi } from 'vitest'
import { APP_CONFIG, DEFAULT_USER_CONFIG, type ChatMessage } from '@tyco/shared'
import { createLlmActions, voiceCorrectionRules } from './llm-actions'
import { CHAT_TITLE_INSTRUCTIONS } from '../chat/chat-title'
import { chatAnswer } from '../chat/testing'
import { LlmError } from './llm-client'

function fixture() {
  const userConfig = structuredClone(DEFAULT_USER_CONFIG)
  const aiRequest = Object.assign(
    vi.fn(async () => 'Answer'),
    { chatTurn: vi.fn(async () => chatAnswer('Answer')) }
  )
  const notifyEmptyText = vi.fn()
  const actions = createLlmActions({
    aiRequest,
    getUserConfig: () => userConfig,
    getAppConfig: () => APP_CONFIG,
    notifyEmptyText,
  })
  return { userConfig, aiRequest, notifyEmptyText, actions }
}

describe('LLM application actions', () => {
  it('reads the current rules on each correction and preserves cancellation options', async () => {
    const f = fixture()
    const signal = new AbortController().signal
    f.userConfig.llm.tasks.correction.rule = 'First rules'
    await f.actions.correctText('Sample', { signal, notifyError: false })
    expect(f.aiRequest).toHaveBeenLastCalledWith('correction', 'Sample', {
      instructions: APP_CONFIG.aiInstructions.correction,
      rules: 'First rules',
      signal,
      notifyError: false,
    })
    f.userConfig.llm.tasks.correction.rule = 'Updated rules'
    await f.actions.correctText('Next')
    expect(f.aiRequest).toHaveBeenLastCalledWith(
      'correction',
      'Next',
      expect.objectContaining({ rules: 'Updated rules' })
    )
  })

  it('runs voice correction on the correction model with its own instructions and rules', async () => {
    const f = fixture()
    f.userConfig.llm.tasks.voiceCorrection.rule = 'Voice rules'
    const signal = new AbortController().signal
    expect(await f.actions.voiceCorrection('Transcript', signal)).toBe('Answer')
    expect(f.aiRequest).toHaveBeenCalledWith('correction', 'Transcript', {
      instructions: APP_CONFIG.aiInstructions.voiceCorrection,
      rules: 'Voice rules',
      signal,
    })
  })

  it('uses the voice task with a structured schema and minimal correction instructions', async () => {
    const f = fixture()
    f.userConfig.llm.tasks.voiceCorrection.rule = 'Keep domain terms'
    f.aiRequest.mockResolvedValue('{"edits":[]}')
    const signal = new AbortController().signal
    expect(
      await f.actions.contextualVoiceCorrection('Transcript', signal)
    ).toEqual({ edits: [] })
    expect(f.aiRequest).toHaveBeenCalledWith(
      'correction',
      'Transcript',
      expect.objectContaining({
        instructions: expect.stringContaining('Never paraphrase'),
        rules: 'Keep domain terms',
        schema: expect.anything(),
        signal,
        notifyError: false,
      })
    )
  })

  it('falls back to instruction-guided JSON when structured schema output fails', async () => {
    const f = fixture()
    f.userConfig.llm.tasks.voiceCorrection.rule = 'Keep domain terms'
    f.aiRequest
      .mockRejectedValueOnce(
        new LlmError('invalid_request', 'Structured output schema unsupported')
      )
      .mockResolvedValueOnce(
        '```json\n{"edits":[{"old":"a","new":"b","reason":"typo"}]}\n```'
      )
    const signal = new AbortController().signal
    expect(
      await f.actions.contextualVoiceCorrection('Transcript', signal)
    ).toEqual({ edits: [{ old: 'a', new: 'b', reason: 'typo' }] })
    expect(f.aiRequest).toHaveBeenCalledTimes(2)
    expect(f.aiRequest).toHaveBeenLastCalledWith(
      'correction',
      'Transcript',
      expect.objectContaining({
        instructions: expect.stringContaining('Return a valid raw JSON object'),
        rules: 'Keep domain terms',
        signal,
        notifyError: false,
      })
    )
    const lastCall = f.aiRequest.mock.calls.at(-1) as unknown[] | undefined
    expect(
      (lastCall?.[2] as { schema?: unknown } | undefined)?.schema
    ).toBeUndefined()
  })

  it.each([
    'auth',
    'rate_limit',
    'provider_unavailable',
    'timeout',
    'content_filter',
  ] as const)(
    'preserves %s without another correction request',
    async (kind) => {
      const f = fixture()
      const error = new LlmError(kind, 'Provider failure')
      f.aiRequest.mockRejectedValueOnce(error)
      await expect(
        f.actions.contextualVoiceCorrection(
          'Transcript',
          new AbortController().signal
        )
      ).rejects.toBe(error)
      expect(f.aiRequest).toHaveBeenCalledOnce()
    }
  )

  it('preserves chat history, model and streaming options without mutating messages', async () => {
    const f = fixture()
    const history: ChatMessage[] = [{ role: 'assistant', content: 'Previous' }]
    const onUpdate = vi.fn()
    await f.actions.sendChatMessage('Question', history, undefined, {
      modelId: 'chosen',
      rules: 'Chat rules',
      onUpdate,
    })
    expect(history).toEqual([{ role: 'assistant', content: 'Previous' }])
    expect(f.aiRequest.chatTurn).toHaveBeenCalledWith(
      [...history, { role: 'user', content: 'Question' }],
      {
        modelId: 'chosen',
        onUpdate,
        notifyError: false,
        instructions: APP_CONFIG.aiInstructions.chat,
        rules: 'Chat rules',
      }
    )
    const message: ChatMessage = {
      role: 'user',
      content: 'Image question',
      images: [
        { id: 'image', mediaType: 'image/webp', width: 1, height: 1, size: 1 },
      ],
    }
    await f.actions.sendChatMessage(message, [], 'Custom instructions', {
      modelId: 'chosen',
      onUpdate,
    })
    expect(f.aiRequest.chatTurn).toHaveBeenLastCalledWith(
      [message],
      expect.objectContaining({ instructions: 'Custom instructions' })
    )
  })

  it('generates a title on the selected model without user chat rules', async () => {
    const f = fixture()
    f.aiRequest.mockResolvedValue('"A useful title"')
    const signal = new AbortController().signal
    expect(
      await f.actions.generateChatTitle('Question', 'Answer', 'model', signal)
    ).toBe('A useful title')
    expect(f.aiRequest).toHaveBeenCalledWith('chat', expect.any(String), {
      modelId: 'model',
      notifyError: false,
      instructions: CHAT_TITLE_INSTRUCTIONS,
      signal,
    })
  })

  it('uses a trimmed custom prompt and refuses empty inputs', async () => {
    const f = fixture()
    expect(
      await f.actions.transformationPrompt('  Summarize  ', 'Sample')
    ).toBe('Answer')
    expect(f.aiRequest).toHaveBeenCalledWith('rewrite', 'Sample', {
      instructions: APP_CONFIG.aiInstructions.transformation,
      rules: 'Summarize',
    })
    expect(await f.actions.stylingPrompt('Make it formal', 'Sample')).toBe(
      'Answer'
    )
    expect(f.aiRequest).toHaveBeenLastCalledWith('rewrite', 'Sample', {
      instructions: APP_CONFIG.aiInstructions.styling,
      rules: 'Make it formal',
    })
    f.aiRequest.mockClear()
    await expect(
      f.actions.transformationPrompt('  ', 'Sample')
    ).rejects.toThrow('The instruction is empty')
    expect(await f.actions.transformationPrompt('Prompt')).toBe('')
    expect(await f.actions.correctText('  ')).toBe('')
    expect(f.notifyEmptyText).toHaveBeenCalledTimes(2)
    expect(f.aiRequest).not.toHaveBeenCalled()
  })

  it.each(['```json\n{}\n```', '<output>Words</output>', 'Result: prose'])(
    'preserves the format requested by rewrite rules (%s)',
    async (output) => {
      const f = fixture()
      f.aiRequest.mockResolvedValue(output)
      expect(await f.actions.transformationPrompt('Convert', 'Sample')).toBe(
        output
      )
      expect(await f.actions.stylingPrompt('Restyle', 'Sample')).toBe(output)
    }
  )

  it('reports no empty text when errors are not reported', async () => {
    const f = fixture()
    expect(await f.actions.correctText(' ', { notifyError: false })).toBe('')
    expect(f.notifyEmptyText).not.toHaveBeenCalled()
  })

  it('strips the wrapping a model adds to a task result', async () => {
    const f = fixture()
    f.aiRequest.mockResolvedValue('Here is the corrected text:\nFixed')
    expect(await f.actions.correctText('Fixd')).toBe('Fixed')
  })

  it('keeps the whitespace around a corrected text', async () => {
    const f = fixture()
    f.aiRequest.mockResolvedValue('Fixed text\n')
    expect(await f.actions.correctText('  Fixd text ')).toBe('  Fixed text ')
  })

  it('rejects a correction whose wrapper contains no text', async () => {
    const f = fixture()
    f.aiRequest.mockResolvedValue('<result> </result>')
    await expect(f.actions.correctText('Some text')).rejects.toMatchObject({
      kind: 'invalid_output',
    })
  })

  it('preserves request failures for the caller', async () => {
    const f = fixture()
    const error = new Error('Provider unavailable')
    f.aiRequest.mockRejectedValue(error)
    await expect(f.actions.correctText('Sample')).rejects.toBe(error)
  })
})

describe('voice correction rules', () => {
  it('add the message a voice reply answers', () => {
    expect(voiceCorrectionRules('Be brief', undefined)).toBe('Be brief')
    const rules = voiceCorrectionRules('Be brief', 'Meet Zoë at 5')
    expect(rules).toContain('Be brief')
    expect(rules).toContain('Meet Zoë at 5')
    expect(voiceCorrectionRules(undefined, ' ')).toBeUndefined()
  })
})
