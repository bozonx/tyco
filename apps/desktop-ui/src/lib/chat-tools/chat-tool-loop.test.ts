import type { ModelMessage } from '@bozonx/ai-kit'
import { describe, expect, it, vi } from 'vitest'

import type { LlmStreamEvent } from '../llm/llm-client'
import { createFakeLlmStream, textAnswer } from '../llm/testing'
import { runChatToolLoop, type ChatToolLoopState } from './chat-tool-loop'
import { createChatToolPolicy } from './chat-tool-policy'
import type { ChatToolSet } from './chat-tool-registry'

const prompt = {
  messages: [{ role: 'user', content: 'Time?' }] as ModelMessage[],
}

const toolSet: ChatToolSet = {
  tools: {},
  toolApproval: () => 'approved',
  definitions: new Map(),
  truncatedCallIds: new Set(),
  approvalKey: (toolName) => toolName,
  approvalInfo: (toolName) => ({
    approvalKey: toolName,
    source: { kind: 'core', id: 'test' },
    annotations: { readOnlyHint: true, openWorldHint: false },
  }),
}

const assistantCall: ModelMessage = {
  role: 'assistant',
  content: [
    { type: 'tool-call', toolCallId: 'c1', toolName: 'now', input: {} },
    { type: 'tool-approval-request', approvalId: 'a1', toolCallId: 'c1' },
  ],
}

const approvalStop: LlmStreamEvent[] = [
  { type: 'model', provider: 'fake', model: 'fake-model' },
  { type: 'text', text: 'Let me check.' },
  { type: 'tool-call', toolCallId: 'c1', toolName: 'now', input: {} },
  {
    type: 'approval-request',
    approvalId: 'a1',
    toolCallId: 'c1',
    toolName: 'now',
    input: {},
  },
  { type: 'step-finish', step: 0, finishReason: 'tool-calls' },
  {
    type: 'finish',
    finishReason: 'tool-calls',
    text: 'Let me check.',
    responseMessages: [assistantCall],
  },
]

const afterApproval: LlmStreamEvent[] = [
  { type: 'model', provider: 'fake', model: 'fake-model' },
  {
    type: 'tool-result',
    toolCallId: 'c1',
    toolName: 'now',
    output: '12:00',
    isError: false,
  },
  { type: 'text', text: 'It is noon.' },
  { type: 'step-finish', step: 0, finishReason: 'stop' },
  {
    type: 'finish',
    finishReason: 'stop',
    text: 'It is noon.',
    responseMessages: [],
  },
]

function setup(
  script: Parameters<typeof createFakeLlmStream>[0],
  decision: 'allow-once' | 'allow-session' | 'deny' = 'allow-once'
) {
  const fake = createFakeLlmStream(script)
  const policy = createChatToolPolicy({ canAsk: true })
  const requestApproval = vi.fn(async () => decision)
  const updates: ChatToolLoopState[] = []
  const deps = { stream: fake.stream, requestApproval, policy }
  const input = {
    prompt,
    tools: toolSet,
    maxStepCount: 8,
    signal: new AbortController().signal,
    onUpdate: (state: ChatToolLoopState) => updates.push(state),
  }
  return { fake, policy, requestApproval, updates, deps, input }
}

describe('chat-tool-loop', () => {
  it('is one plain call without tools', async () => {
    const { deps, input, fake } = setup([textAnswer('Hello')])

    const result = await runChatToolLoop(deps, { ...input, tools: null })

    expect(result).toEqual({
      content: 'Hello',
      parts: [{ type: 'text', text: 'Hello' }],
    })
    expect(fake.calls[0].options.tools).toBeUndefined()
  })

  it('records the steps and continues after an approval', async () => {
    const { deps, input, fake, requestApproval, updates } = setup([
      approvalStop,
      afterApproval,
    ])
    let stateWhileAsking: unknown
    requestApproval.mockImplementation(async () => {
      stateWhileAsking = structuredClone(updates.at(-1)?.parts[1])
      return 'allow-once'
    })

    const result = await runChatToolLoop(deps, input)

    expect(requestApproval).toHaveBeenCalledWith(
      expect.objectContaining({
        approvalId: 'a1',
        toolCallId: 'c1',
        toolName: 'now',
        input: {},
        approvalKey: 'now',
        source: { kind: 'core', id: 'test' },
        annotations: { readOnlyHint: true, openWorldHint: false },
        batchId: 'step-0',
      }),
      input.signal
    )
    expect(stateWhileAsking).toMatchObject({
      state: 'awaiting-approval',
      approvalId: 'a1',
    })
    expect(result.content).toBe('Let me check.\n\nIt is noon.')
    expect(result.parts).toEqual([
      { type: 'text', text: 'Let me check.' },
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
    ])
    expect(fake.calls[1].prompt.messages).toEqual([
      ...prompt.messages,
      assistantCall,
      {
        role: 'tool',
        content: [
          { type: 'tool-approval-response', approvalId: 'a1', approved: true },
        ],
      },
    ])
    // one step was used before the approval
    expect(fake.calls[0].options.maxSteps).toBe(8)
    expect(fake.calls[1].options.maxSteps).toBe(7)
  })

  it('tells the model about a refused call', async () => {
    const denied: LlmStreamEvent[] = [
      { type: 'model', provider: 'fake', model: 'fake-model' },
      { type: 'tool-denied', toolCallId: 'c1', toolName: 'now' },
      ...textAnswer('I could not check.').slice(1),
    ]
    const { deps, input, fake } = setup([approvalStop, denied], 'deny')

    const result = await runChatToolLoop(deps, input)

    expect(result.parts[1]).toMatchObject({
      type: 'tool-call',
      state: 'denied',
    })
    expect(fake.calls[1].prompt.messages.at(-1)).toEqual({
      role: 'tool',
      content: [
        {
          type: 'tool-approval-response',
          approvalId: 'a1',
          approved: false,
          reason: 'This tool call was not approved.',
        },
      ],
    })
  })

  it('remembers a permission for the session', async () => {
    const { deps, input, policy } = setup(
      [approvalStop, afterApproval],
      'allow-session'
    )

    await runChatToolLoop(deps, input)

    expect(policy.isAllowedForSession('now')).toBe(true)
  })

  const batchOf = (inputs: unknown[]): LlmStreamEvent[] => [
    { type: 'model', provider: 'fake', model: 'fake-model' },
    ...inputs.flatMap((callInput, index): LlmStreamEvent[] => [
      {
        type: 'tool-call',
        toolCallId: `c${index + 1}`,
        toolName: 'now',
        input: callInput,
      },
      {
        type: 'approval-request',
        approvalId: `a${index + 1}`,
        toolCallId: `c${index + 1}`,
        toolName: 'now',
        input: callInput,
      },
    ]),
    { type: 'step-finish', step: 0, finishReason: 'tool-calls' },
    {
      type: 'finish',
      finishReason: 'tool-calls',
      text: '',
      responseMessages: [],
    },
  ]

  // every call of a batch waits at once; the approvals answer the calls of
  // the same key together, see chat-tool-approvals.test.ts
  it('remembers each scope a batch was allowed for', async () => {
    const { deps, input, requestApproval, policy } = setup(
      [
        batchOf([{ root: 'a' }, { root: 'b' }, { root: 'a' }]),
        textAnswer('Ok'),
      ],
      'allow-session'
    )

    await runChatToolLoop(deps, {
      ...input,
      tools: {
        ...toolSet,
        approvalKey: (toolName, callInput) =>
          `${toolName}:${(callInput as { root: string }).root}`,
      },
    })

    expect(requestApproval).toHaveBeenCalledTimes(3)
    expect(policy.isAllowedForSession('now:a')).toBe(true)
    expect(policy.isAllowedForSession('now:b')).toBe(true)
    expect(policy.isAllowedForSession('now')).toBe(false)
  })

  it('asks about the whole batch at once', async () => {
    const batch = batchOf([{}, {}])
    const { deps, input, fake, requestApproval } = setup(
      [batch, textAnswer('Noon')],
      'allow-session'
    )

    await runChatToolLoop(deps, input)

    expect(requestApproval).toHaveBeenCalledTimes(2)
    expect(fake.calls[1].prompt.messages.slice(-2)).toEqual(
      ['a1', 'a2'].map((approvalId) => ({
        role: 'tool',
        content: [
          { type: 'tool-approval-response', approvalId, approved: true },
        ],
      }))
    )
  })

  it('keeps no reasoning and names the call as its tool does', async () => {
    const { deps, input } = setup([
      [
        { type: 'reasoning', text: 'The user wants the time.' },
        { type: 'tool-call', toolCallId: 'c1', toolName: 'now', input: {} },
        ...textAnswer('Noon').slice(1),
      ],
    ])
    const definitions = new Map([
      [
        'now',
        {
          name: 'now',
          source: { kind: 'core' as const, id: 'debug' },
          annotations: { readOnlyHint: true, openWorldHint: false },
          label: 'Current time',
          icon: 'mdi:clock-outline',
          description: 'Tells the time',
          inputSchema: { type: 'object' as const },
          execute: async () => '12:00',
        },
      ],
    ])

    const result = await runChatToolLoop(deps, {
      ...input,
      tools: { ...toolSet, definitions },
    })

    expect(result.parts.map((part) => part.type)).toEqual(['tool-call', 'text'])
    expect(result.parts[0]).toMatchObject({
      label: 'Current time',
      icon: 'mdi:clock-outline',
    })
  })

  it('keeps an output as long as the tool allowed it', async () => {
    const long = 'x'.repeat(30_000)
    const { deps, input } = setup([
      [
        { type: 'tool-call', toolCallId: 'c1', toolName: 'read', input: {} },
        {
          type: 'tool-result',
          toolCallId: 'c1',
          toolName: 'read',
          output: long,
          isError: false,
        },
        ...textAnswer('Done').slice(1),
      ],
    ])

    const result = await runChatToolLoop(deps, input)

    expect(result.parts[1]).toEqual({
      type: 'tool-result',
      toolCallId: 'c1',
      toolName: 'read',
      output: long,
    })
  })

  it('ends the turn after a tool that is the answer', async () => {
    const { deps, input, fake } = setup([
      [
        { type: 'model', provider: 'fake', model: 'fake-model' },
        { type: 'text', text: 'Here you go.' },
        {
          type: 'tool-call',
          toolCallId: 'r1',
          toolName: 'propose_replies',
          input: { blocks: [{ text: 'Hi' }] },
        },
        {
          type: 'tool-result',
          toolCallId: 'r1',
          toolName: 'propose_replies',
          output: { ok: true },
          isError: false,
        },
        { type: 'step-finish', step: 0, finishReason: 'tool-calls' },
        // the step the model would take to repeat the blocks in words
        { type: 'text', text: 'I proposed a reply.' },
        { type: 'step-finish', step: 1, finishReason: 'stop' },
        {
          type: 'finish',
          finishReason: 'stop',
          text: 'I proposed a reply.',
          responseMessages: [],
        },
      ],
    ])
    const definitions = new Map([
      [
        'propose_replies',
        {
          name: 'propose_replies',
          source: { kind: 'core' as const, id: 'replyBlocks' },
          annotations: { readOnlyHint: true, openWorldHint: false },
          description: '',
          inputSchema: { type: 'object' as const },
          endsTurn: true,
          execute: async () => ({ ok: true }),
        },
      ],
    ])

    const result = await runChatToolLoop(deps, {
      ...input,
      tools: { ...toolSet, definitions },
    })

    expect(result.content).toBe('Here you go.')
    expect(result.parts.map((part) => part.type)).toEqual([
      'text',
      'tool-call',
      'tool-result',
    ])
    expect(fake.calls).toHaveLength(1)
    expect(fake.calls[0].options.signal?.aborted).toBe(true)
  })

  it('keeps the input of a call as its tool wants it stored', async () => {
    const { deps, input } = setup([
      [
        {
          type: 'tool-call',
          toolCallId: 'f1',
          toolName: 'memory_replace',
          input: { file: 'core.md', old: '- secret', forget: true },
        },
        {
          type: 'tool-result',
          toolCallId: 'f1',
          toolName: 'memory_replace',
          output: 'Forgot the text in core.md',
          isError: false,
        },
        { type: 'step-finish', step: 0, finishReason: 'tool-calls' },
        { type: 'text', text: 'Forgotten.' },
        { type: 'step-finish', step: 1, finishReason: 'stop' },
        {
          type: 'finish',
          finishReason: 'stop',
          text: 'Forgotten.',
          responseMessages: [],
        },
      ],
    ])
    const definitions = new Map([
      [
        'memory_replace',
        {
          name: 'memory_replace',
          source: { kind: 'core' as const, id: 'memory' },
          annotations: { destructiveHint: false, openWorldHint: false },
          description: '',
          inputSchema: { type: 'object' as const },
          storedInput: (value: unknown) => ({
            ...(value as Record<string, unknown>),
            old: '',
          }),
          execute: async () => 'Forgot the text in core.md',
        },
      ],
    ])

    const result = await runChatToolLoop(deps, {
      ...input,
      tools: { ...toolSet, definitions },
    })

    const call = result.parts.find((part) => part.type === 'tool-call')
    expect(call).toMatchObject({ input: { old: '', forget: true } })
    expect(JSON.stringify(result.parts)).not.toContain('secret')
  })

  it('offers no tools on the last step', async () => {
    const { deps, input, fake } = setup([textAnswer('Done')])

    await runChatToolLoop(deps, { ...input, maxStepCount: 3 })

    const prepareStep = fake.calls[0].options.prepareStep!
    const step = (stepNumber: number) =>
      (prepareStep as (options: { stepNumber: number }) => unknown)({
        stepNumber,
      })
    expect(step(0)).toBeUndefined()
    expect(step(2)).toEqual({ activeTools: [], toolChoice: 'none' })
  })

  it('records tool results as seen only when preparing an actual model step', async () => {
    const { deps, input, fake } = setup([approvalStop, afterApproval])
    const noteModelStep = vi.fn()
    await runChatToolLoop(deps, {
      ...input,
      tools: { ...toolSet, noteModelStep },
    })

    expect(noteModelStep).not.toHaveBeenCalled()
    const messages: ModelMessage[] = [
      {
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            toolCallId: 'c1',
            toolName: 'now',
            output: { type: 'text', value: '12:00' },
          },
        ],
      },
    ]
    const prepareStep = fake.calls[1].options.prepareStep!
    await prepareStep({ stepNumber: 0, messages } as Parameters<
      typeof prepareStep
    >[0])
    expect(noteModelStep).toHaveBeenCalledOnce()
    expect(noteModelStep).toHaveBeenCalledWith(messages)
  })

  it('fails as a step limit when an approval comes at the last step', async () => {
    const { deps, input } = setup([approvalStop])

    await expect(
      runChatToolLoop(deps, { ...input, maxStepCount: 1 })
    ).rejects.toMatchObject({
      kind: 'step_limit',
      partialText: 'Let me check.',
    })
  })

  it('skips the model when the turn was already cancelled', async () => {
    const { deps, input, fake } = setup([afterApproval])
    const result = await runChatToolLoop(deps, {
      ...input,
      signal: AbortSignal.abort(),
    })

    expect(result).toEqual({ content: '', parts: [] })
    expect(fake.calls).toHaveLength(0)
  })

  it('stops while waiting for an approval when aborted', async () => {
    const controller = new AbortController()
    const { deps, input, fake } = setup([approvalStop, afterApproval])
    deps.requestApproval.mockImplementation(async () => {
      controller.abort()
      return 'allow-once'
    })

    const result = await runChatToolLoop(deps, {
      ...input,
      signal: controller.signal,
    })

    expect(fake.calls).toHaveLength(1)
    expect(result.parts[1]).toMatchObject({ state: 'awaiting-approval' })
  })

  it('marks a failed and a cut output', async () => {
    const { deps, input } = setup([
      [
        { type: 'tool-call', toolCallId: 'c1', toolName: 'read', input: {} },
        {
          type: 'tool-result',
          toolCallId: 'c1',
          toolName: 'read',
          output: new Error('No such file'),
          isError: true,
        },
        { type: 'tool-call', toolCallId: 'c2', toolName: 'read', input: {} },
        {
          type: 'tool-result',
          toolCallId: 'c2',
          toolName: 'read',
          output: 'part',
          isError: false,
        },
        ...textAnswer('Done').slice(1),
      ],
    ])

    const result = await runChatToolLoop(deps, {
      ...input,
      tools: { ...toolSet, truncatedCallIds: new Set(['c2']) },
    })

    expect(result.parts.slice(0, 4)).toEqual([
      expect.objectContaining({ toolCallId: 'c1', state: 'error' }),
      {
        type: 'tool-result',
        toolCallId: 'c1',
        toolName: 'read',
        output: 'No such file',
        isError: true,
      },
      expect.objectContaining({ toolCallId: 'c2', state: 'done' }),
      {
        type: 'tool-result',
        toolCallId: 'c2',
        toolName: 'read',
        output: 'part',
        isTruncated: true,
      },
    ])
  })

  it('asks instead of auto-approving when isAfterUntrustedContent requires explicit approval', async () => {
    const { deps, input } = setup([approvalStop, afterApproval])
    const isApprovedForSession = vi.fn(
      (
        _toolName: string,
        _input: unknown,
        options?: { isAfterUntrustedContent?: boolean }
      ) => !options?.isAfterUntrustedContent
    )

    await runChatToolLoop(deps, {
      ...input,
      tools: {
        ...toolSet,
        approvalInfo: () => ({
          approvalKey: 'http_request:https://api.example.com',
          source: { kind: 'core', id: 'http' },
          annotations: {},
          isAfterUntrustedContent: true,
        }),
        isApprovedForSession,
      },
    })

    expect(isApprovedForSession).toHaveBeenCalledWith(
      'now',
      {},
      { isAfterUntrustedContent: true }
    )
    expect(deps.requestApproval).toHaveBeenCalledTimes(1)
  })
})
