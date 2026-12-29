import {
  COMMAND_TOOL,
  COMMANDS_SOURCE,
  commandToolRef,
} from '../chat-tools/tool-catalog'
import type { ChatToolProvider } from '../chat-tools/chat-tool-registry'
import type { ToolSet } from '@bozonx/ai-kit'
import { expect, it, vi } from 'vitest'

import type { LlmStreamEvent, LlmStreamOptions } from '../llm/llm-client'
import type { LlmPrompt } from '../llm/llm-prompt'
import { CALL_LIMIT_NOTICE, createAiCommandRunner } from './ai-command-runner'

const commandProvider = (
  execute: (input: unknown) => Promise<unknown>,
  commandId = 'one'
): ChatToolProvider => ({
  id: 'commands',
  tools: () => [
    {
      name: `cmd_${commandId}`,
      source: COMMANDS_SOURCE,
      catalogName: commandId,
      annotations: COMMAND_TOOL,
      label: 'One',
      description: 'Does it',
      inputSchema: { type: 'object', properties: {} },
      execute,
    },
  ],
})

it('caps parallel command execution and disables tools for the final answer', async () => {
  const execute = vi.fn(async () => 'Done')
  async function* stream(
    _task: string,
    _prompt: LlmPrompt,
    options: LlmStreamOptions = {}
  ): AsyncGenerator<LlmStreamEvent> {
    const tool = Object.values(options.tools as ToolSet)[0]!
    const call = tool.execute!
    const results = await Promise.all(
      Array.from({ length: 3 }, (_, index) =>
        call(
          {},
          {
            toolCallId: String(index),
            messages: [],
            context: undefined,
            abortSignal: options.signal,
          }
        )
      )
    )
    expect(execute).toHaveBeenCalledTimes(1)
    expect(results[1]).toBe(CALL_LIMIT_NOTICE)
    expect(results[2]).toBe(CALL_LIMIT_NOTICE)
    expect(options.maxSteps).toBe(2)
    expect(
      await options.prepareStep!({ stepNumber: 1 } as Parameters<
        NonNullable<LlmStreamOptions['prepareStep']>
      >[0])
    ).toEqual({ activeTools: [], toolChoice: 'none' })
    yield { type: 'text', text: 'Finished' }
  }
  const run = createAiCommandRunner({
    stream,
    instructions: () => '',
    defaultMaxSteps: () => 1,
  })
  expect(
    await run(
      { prompt: 'Do it', tools: ['one'].map((id) => commandToolRef(id)) },
      '',
      {
        signal: new AbortController().signal,
        providers: [commandProvider(execute)],
      }
    )
  ).toBe('Finished')
})

it('answers with the output of the last command when the model says nothing after it', async () => {
  async function* stream(
    _task: string,
    _prompt: LlmPrompt,
    options: LlmStreamOptions = {}
  ): AsyncGenerator<LlmStreamEvent> {
    const tool = Object.values(options.tools as ToolSet)[0]!
    yield { type: 'text', text: 'Running it. ' }
    yield { type: 'tool-call', toolCallId: '1', toolName: 'cmd_one', input: {} }
    await tool.execute!(
      {},
      {
        toolCallId: '1',
        messages: [],
        context: undefined,
        abortSignal: options.signal,
      }
    )
  }
  const run = createAiCommandRunner({
    stream,
    instructions: () => '',
    defaultMaxSteps: () => 1,
  })
  expect(
    await run(
      { prompt: 'Do it', tools: ['one'].map((id) => commandToolRef(id)) },
      '',
      {
        signal: new AbortController().signal,
        providers: [commandProvider(async () => 'Output of one')],
      }
    )
  ).toBe('Output of one')
})

it('does not answer with the status of a command that returned no text', async () => {
  async function* stream(
    _task: string,
    _prompt: LlmPrompt,
    options: LlmStreamOptions = {}
  ): AsyncGenerator<LlmStreamEvent> {
    const tool = Object.values(options.tools as ToolSet)[0]!
    yield { type: 'tool-call', toolCallId: '1', toolName: 'cmd_one', input: {} }
    await tool.execute!(
      {},
      {
        toolCallId: '1',
        messages: [],
        context: undefined,
        abortSignal: options.signal,
      }
    )
  }
  const run = createAiCommandRunner({
    stream,
    instructions: () => '',
    defaultMaxSteps: () => 1,
  })
  expect(
    await run(
      { prompt: 'Do it', tools: ['one'].map((id) => commandToolRef(id)) },
      '',
      {
        signal: new AbortController().signal,
        providers: [commandProvider(async () => 'Done')],
      }
    )
  ).toBe('')
})

it('includes tool provider instructions in system prompt for regular AI commands', async () => {
  let system: string | undefined
  async function* stream(
    _task: string,
    prompt: LlmPrompt
  ): AsyncGenerator<LlmStreamEvent> {
    system = prompt.system
    yield { type: 'text', text: 'Answer' }
  }
  const run = createAiCommandRunner({
    stream,
    instructions: () => 'App instructions',
    defaultMaxSteps: () => 2,
  })
  await run(
    { prompt: 'Search', tools: [{ sourceKind: 'core', sourceId: 'web' }] },
    'query',
    {
      signal: new AbortController().signal,
      providers: [
        {
          id: 'web',
          instructions: () => 'Web grounding rules.',
          tools: () => [
            {
              name: 'web_search',
              source: { kind: 'core', id: 'web' },
              annotations: { readOnlyHint: true, openWorldHint: true },
              description: 'Searches web',
              inputSchema: { type: 'object', properties: {} },
              execute: async () => 'results',
            },
          ],
        },
      ],
    }
  )
  expect(system).toContain('Web grounding rules.')
})

it.each([true, false])(
  'denies a tool approval request without asking (quiet: %s)',
  async (isQuiet) => {
    let didRequest = false
    const stream = vi.fn(async function* (): AsyncGenerator<LlmStreamEvent> {
      if (didRequest) {
        yield { type: 'text', text: 'Finished' }
        return
      }
      didRequest = true
      yield {
        type: 'tool-call',
        toolName: 'now',
        toolCallId: 'call',
        input: {},
      }
      yield {
        type: 'approval-request',
        approvalId: 'approval',
        toolName: 'now',
        toolCallId: 'call',
        input: {},
      }
      yield {
        type: 'finish',
        finishReason: 'tool-calls',
        text: '',
        responseMessages: [
          {
            role: 'assistant',
            content: [
              {
                type: 'tool-call',
                toolCallId: 'call',
                toolName: 'now',
                input: {},
              },
              {
                type: 'tool-approval-request',
                approvalId: 'approval',
                toolCallId: 'call',
              },
            ],
          },
        ],
      }
    })
    const run = createAiCommandRunner({
      stream,
      instructions: () => '',
      defaultMaxSteps: () => 2,
    })
    const result = run({ prompt: 'Look up the time', tools: [] }, '', {
      signal: new AbortController().signal,
      isQuiet,
    })
    await expect(result).resolves.toBe('Finished')
  }
)

it('waits for instructions that are still being put together', async () => {
  let system: string | undefined
  async function* stream(
    _task: string,
    prompt: LlmPrompt
  ): AsyncGenerator<LlmStreamEvent> {
    system = prompt.system
    yield { type: 'text', text: 'Done' }
  }
  const run = createAiCommandRunner({
    stream,
    instructions: async () => 'Operating system: Linux.',
    defaultMaxSteps: () => 1,
  })
  await run({ prompt: 'Do it', tools: [] }, '', {
    signal: new AbortController().signal,
  })
  expect(system).toMatch(/^Operating system: Linux\.\n\nCommand instructions:/)
})

it.each(['read-only', 'off'] as const)(
  'allows an explicitly granted web call of a profile command with memory: %s',
  async (memoryMode) => {
    let decision: unknown
    async function* stream(
      _task: string,
      _prompt: LlmPrompt,
      options: LlmStreamOptions = {}
    ): AsyncGenerator<LlmStreamEvent> {
      decision = await (options.toolApproval as (options: unknown) => unknown)({
        toolCall: {
          toolName: 'web_fetch',
          toolCallId: '1',
          input: { url: 'https://x.test' },
        },
      })
      yield { type: 'text', text: 'Done' }
    }
    const run = createAiCommandRunner({
      stream,
      instructions: () => '',
      defaultMaxSteps: () => 3,
    })
    await run(
      { prompt: 'Digest', tools: [{ sourceKind: 'core', sourceId: 'web' }] },
      'text',
      {
        signal: new AbortController().signal,
        profile: {
          scope: {
            kind: 'profileCommand',
            profileId: 'writer',
            commandId: 'digest',
            catalog: undefined,
            tools: [{ sourceKind: 'core', sourceId: 'web' }],
          },
          instructions: 'Memory: the user is Ann',
          memoryMode,
        },
        providers: [
          {
            id: 'web',
            tools: () => [
              {
                name: 'web_fetch',
                source: { kind: 'core', id: 'web' },
                annotations: { readOnlyHint: true, openWorldHint: true },
                description: 'Fetches a page',
                inputSchema: { type: 'object', properties: {} },
                execute: async () => 'page',
              },
            ],
          },
        ],
      }
    )
    expect(decision).toEqual('approved')
  }
)
