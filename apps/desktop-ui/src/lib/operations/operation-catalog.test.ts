import { nextTick, ref } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createCommand } from '../commands/command-config'

import {
  buildOperationCatalog,
  createOperationCatalogSync,
} from './operation-catalog'
import { createOperationRegistry } from './operation-registry'
import {
  NO_INPUT_SCHEMA,
  TEXT_INPUT_SCHEMA,
  type OperationDefinition,
} from './operation-types'

const tool = (
  id: string,
  extra: Partial<OperationDefinition> = {}
): OperationDefinition => ({
  id,
  description: id,
  inputSchema: TEXT_INPUT_SCHEMA,
  run: async () => ({ ok: true }),
  ...extra,
})

const structured = {
  type: 'object' as const,
  properties: { at: { type: 'string' as const } },
}

describe('buildOperationCatalog', () => {
  it('uses command overrides and plugin defaults for the effective schema', () => {
    const registry = createOperationRegistry([])
    const mode = ref('structured')
    registry.registerPluginOperations(
      'Home',
      [
        tool('dynamic', {
          inputSchemaFor: (config) =>
            config.mode === 'structured' ? structured : NO_INPUT_SCHEMA,
        }),
      ],
      () => ({ mode: mode.value })
    )
    const command = createCommand('Home.dynamic', 'dynamic')
    const build = () =>
      buildOperationCatalog(registry.list(), (key) => key, [command])[0]!
    expect(build().commandInputs?.dynamic).toEqual({
      operationConfig: {},
      input: 'structured',
      inputSchema: structured,
      recipientRevision: expect.stringMatching(/^[a-f0-9]{64}$/),
      availableToAgent: true,
    })
    mode.value = 'none'
    expect(build().commandInputs?.dynamic?.input).toBe('none')
    command.operationConfig = { mode: 'structured' }
    expect(build().commandInputs?.dynamic?.input).toBe('structured')
  })

  it('describes the input and the availability of each tool', () => {
    const registry = createOperationRegistry([
      tool('script'),
      tool('core.translate', { getUnavailableReasonKey: () => 'reason.noLlm' }),
    ])
    registry.registerPluginOperations('Home', [
      tool('lights', { inputSchema: NO_INPUT_SCHEMA }),
      tool('remind', {
        inputSchema: structured,
        parseText: async () => ({ ok: true, input: {} }),
      }),
      tool('todo', { inputSchema: structured }),
    ])
    expect(buildOperationCatalog(registry.list(), (key) => `t:${key}`)).toEqual(
      [
        {
          id: 'script',
          canRunQuietly: true,
          input: 'text',
          available: true,
          commandInputs: {},
          inputSchema: TEXT_INPUT_SCHEMA,
        },
        {
          id: 'core.translate',
          canRunQuietly: true,
          input: 'text',
          available: false,
          reason: 't:reason.noLlm',
          commandInputs: {},
          inputSchema: TEXT_INPUT_SCHEMA,
        },
        {
          id: 'Home.lights',
          canRunQuietly: false,
          input: 'none',
          available: true,
          commandInputs: {},
          inputSchema: NO_INPUT_SCHEMA,
        },
        {
          id: 'Home.remind',
          canRunQuietly: false,
          input: 'parsed',
          available: true,
          commandInputs: {},
          inputSchema: structured,
        },
        {
          id: 'Home.todo',
          canRunQuietly: false,
          input: 'structured',
          available: true,
          commandInputs: {},
          inputSchema: structured,
        },
      ]
    )
  })
})

describe('createOperationCatalogSync', () => {
  afterEach(() => vi.useRealTimers())
  it('resends effective schemas when command settings change', async () => {
    const registry = createOperationRegistry([
      tool('dynamic', {
        inputSchemaFor: (config) =>
          config.noInput ? NO_INPUT_SCHEMA : TEXT_INPUT_SCHEMA,
      }),
    ])
    const commands = ref([createCommand('dynamic', 'configured')])
    const send = vi.fn()
    const sync = createOperationCatalogSync({
      tools: () => registry.list(),
      commands: () => commands.value,
      t: (key) => key,
      send,
      reportError: vi.fn(),
    })
    sync.start()
    expect(send.mock.calls[0][0][0].commandInputs.configured.input).toBe('text')
    commands.value[0]!.operationConfig = { noInput: true }
    await nextTick()
    expect(send).toHaveBeenCalledTimes(2)
    expect(send.mock.calls[1][0][0].commandInputs.configured.input).toBe('none')
    sync.dispose()
  })

  it('sends the catalog on start and again only when it changes', async () => {
    const registry = createOperationRegistry([tool('script')])
    const llmReady = ref(false)
    registry.registerCoreOperations([
      tool('core.correct', {
        getUnavailableReasonKey: () => (llmReady.value ? undefined : 'noLlm'),
      }),
    ])
    const send = vi.fn()
    const sync = createOperationCatalogSync({
      tools: () => registry.list(),
      t: (key) => key,
      send,
      reportError: vi.fn(),
    })
    sync.start()
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0][0]).toHaveLength(2)

    registry.registerPluginOperations('Notes', [tool('write')])
    await nextTick()
    expect(send).toHaveBeenCalledTimes(2)
    expect(
      send.mock.calls[1][0].map((entry: { id: string }) => entry.id)
    ).toEqual(['script', 'core.correct', 'Notes.write'])

    // the plugins load again with the same tools
    registry.unregisterPlugin('Notes')
    registry.registerPluginOperations('Notes', [tool('write')])
    await nextTick()
    expect(send).toHaveBeenCalledTimes(2)

    llmReady.value = true
    await nextTick()
    expect(send).toHaveBeenCalledTimes(3)
    expect(send.mock.calls[2][0][1]).toEqual({
      id: 'core.correct',
      canRunQuietly: true,
      inputSchema: TEXT_INPUT_SCHEMA,
      commandInputs: {},
      input: 'text',
      available: true,
    })

    sync.dispose()
    registry.unregisterPlugin('Notes')
    await nextTick()
    expect(send).toHaveBeenCalledTimes(3)
  })
})

describe('catalog delivery failures', () => {
  afterEach(() => vi.useRealTimers())
  it('retries an unchanged catalog after a failure and cancels retries on disposal', async () => {
    vi.useFakeTimers()
    const send = vi
      .fn()
      .mockRejectedValueOnce(new Error('Unavailable'))
      .mockResolvedValue(undefined)
    const reportError = vi.fn()
    const sync = createOperationCatalogSync({
      tools: () => [],
      t: (key) => key,
      send,
      reportError,
      retryMs: 100,
    })
    sync.start()
    await Promise.resolve()
    expect(reportError).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(100)
    expect(send).toHaveBeenCalledTimes(2)
    sync.dispose()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('serializes sends and delivers the latest catalog after an in-flight send', async () => {
    const registry = createOperationRegistry([tool('first')])
    let finish!: () => void
    const send = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve
          })
      )
      .mockResolvedValue(undefined)
    const sync = createOperationCatalogSync({
      tools: () => registry.list(),
      t: (key) => key,
      send,
      reportError: vi.fn(),
    })
    sync.start()
    registry.registerCoreOperations([tool('second')])
    await nextTick()
    expect(send).toHaveBeenCalledTimes(1)
    finish()
    await Promise.resolve()
    expect(send).toHaveBeenCalledTimes(2)
    expect(
      send.mock.calls[1][0].map((entry: { id: string }) => entry.id)
    ).toEqual(['first', 'second'])
    sync.dispose()
  })

  it('does not retry a pending send that fails after disposal', async () => {
    vi.useFakeTimers()
    let fail!: (error: Error) => void
    const send = vi.fn(
      () =>
        new Promise<void>((_resolve, reject) => {
          fail = reject
        })
    )
    const reportError = vi.fn()
    const sync = createOperationCatalogSync({
      tools: () => [],
      t: (key) => key,
      send,
      reportError,
    })
    sync.start()
    sync.dispose()
    fail(new Error('Unavailable'))
    await Promise.resolve()
    expect(vi.getTimerCount()).toBe(0)
    expect(reportError).not.toHaveBeenCalled()
  })
})
