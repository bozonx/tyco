import { aiCommandToolContext, toolContext } from '../../test/chat-tool-context'
import { describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_USER_CONFIG,
  type CommandConfig,
  type ProfileToolSettings,
} from '@tyco/shared'

import type {
  RegisteredOperation,
  OperationLookup,
} from '../operations/operation-types'
import { executeWebhook } from '../custom-actions/webhook-executor'
import { createScriptAndWebhookOperations } from '../operations/script-and-webhook-operations'
import { createCommandToolProvider } from './command-tools'
import { commandRecipientRevision } from '../commands/command-revision'
import { createChatToolPolicy } from './chat-tool-policy'
import { createChatToolRegistry } from './chat-tool-registry'
import {
  COMMANDS_SOURCE,
  commandToolRef,
  toolApprovalTargetKey,
} from './tool-catalog'
import { chatToolName } from './tool-name'

const signal = new AbortController().signal

const mockCommand = (patch: Partial<CommandConfig> = {}): CommandConfig => ({
  id: 'cmd-1',
  name: 'Test Command',
  description: 'A helpful tool for the model',
  phrases: [],
  isVoiceEnabled: false,
  operationId: 'script',
  operationConfig: { command: 'echo hello' },
  isLlmArgumentParsingEnabled: false,
  outputAction: 'none',
  isOutputLogged: false,
  isAvailableExternally: false,
  isEnabled: true,
  ...patch,
})

const mockTool = (
  patch: Partial<RegisteredOperation> = {}
): RegisteredOperation => ({
  id: 'script',
  owner: { kind: 'core' },
  description: 'Script runner',
  inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
  run: vi.fn(async () => ({ ok: true, content: 'command output' })),
  ...patch,
})

const createLookup = (
  tools: Record<string, RegisteredOperation> = { script: mockTool() }
): OperationLookup => ({ get: (id) => tools[id] })

const profileSettings = (
  patch: { commandIds?: string[]; isOff?: boolean } = {}
): ProfileToolSettings => ({
  sources: patch.isOff ? { 'commands:commands': { isEnabled: false } } : {},
  tools: {},
  pickedCommandIds: patch.commandIds ?? ['cmd-1'],
})

describe('command-tools', () => {
  it('offers all eligible commands when the profile has no explicit selection', async () => {
    const provider = createCommandToolProvider({
      commands: () => [mockCommand(), mockCommand({ id: 'cmd-2' })],
      operations: createLookup(),
    })

    expect(
      await provider.tools({ ...toolContext('p1'), modelId: 'm1' })
    ).toHaveLength(2)
  })

  it('asks again for a changed command and drops stale AI grants', async () => {
    const original = mockCommand({
      operationConfig: { command: 'echo before' },
    })
    let command = original
    const provider = createCommandToolProvider({
      commands: () => [command],
      operations: createLookup(),
    })
    const revision = commandRecipientRevision(original)
    const profile = {
      ...toolContext('p1', {
        sources: {},
        tools: {
          [toolApprovalTargetKey({
            source: COMMANDS_SOURCE,
            name: original.id,
            recipientRevision: revision,
          })]: 'allow',
        },
      }),
      modelId: 'model',
    }
    const registry = createChatToolRegistry({
      providers: () => [provider],
      policy: createChatToolPolicy({ canAsk: true }),
    })
    const old = await registry.resolve(profile)
    const modelName = await chatToolName(original.id)
    expect(old?.approvalInfo(modelName, {}).alwaysAllow).toBeUndefined()

    const agent = {
      ...aiCommandToolContext('parent', [
        commandToolRef(original.id, revision),
      ]),
      modelId: 'model',
    }
    expect(await provider.tools(agent)).toHaveLength(1)
    command = { ...original, name: 'Renamed' }
    expect(await provider.tools(agent)).toHaveLength(1)

    command = { ...command, operationConfig: { command: 'echo after' } }
    const changed = await registry.resolve(profile)
    expect(changed?.approvalInfo(modelName, {}).alwaysAllow).toHaveLength(1)
    expect(changed?.approvalKey(modelName, {})).not.toBe(
      old?.approvalKey(modelName, {})
    )
    expect(await provider.tools(agent)).toHaveLength(0)
    await expect(
      old?.definitions
        .get(modelName)
        ?.execute(
          {},
          { signal, toolCallId: 'pending', outputLimitCharacters: 100 }
        )
    ).rejects.toThrow('The command changed during this turn')
  })

  it('binds a webhook grant to the destination supplied by device variables', () => {
    const webhook = mockCommand({
      operationId: 'webhook',
      operationConfig: { url: '{{var:HOOK}}' },
    })
    const config = {
      ...DEFAULT_USER_CONFIG,
      variables: [{ id: 'hook', name: 'HOOK' }],
      variableValues: { hook: 'https://before.test' },
    }
    const approved = commandRecipientRevision(webhook, config)
    config.variableValues.hook = 'https://after.test'
    expect(commandRecipientRevision(webhook, config)).not.toBe(approved)

    const withSecret = {
      ...config,
      variables: [{ id: 'hook', name: 'HOOK', isSecret: true }],
      variableValues: {},
    }
    const status = (revision: string) => ({
      'var.hook': { available: true, origins: [], revision },
    })
    expect(
      commandRecipientRevision(webhook, withSecret, undefined, status('first'))
    ).not.toBe(
      commandRecipientRevision(webhook, withSecret, undefined, status('second'))
    )
  })

  it('sends a wrapped webhook only for the destination bound to the call', async () => {
    const command = mockCommand({
      operationId: 'webhook',
      operationConfig: {
        url: '{{var:HOOK}}',
        method: 'POST',
        payloadTemplate: '{{TEXT}}',
      },
    })
    const config = {
      ...DEFAULT_USER_CONFIG,
      variables: [{ id: 'hook', name: 'HOOK' }],
      variableValues: { hook: 'https://before.test' },
    }
    const fetchWebhook = vi.fn(async () => new Response('received'))
    const operation = createScriptAndWebhookOperations({
      executeWebhook: (target, text, signal) =>
        executeWebhook(target, text, fetchWebhook, undefined, signal, {
          HOOK: config.variableValues.hook,
        }),
    }).find(({ id }) => id === 'webhook')!
    const provider = createCommandToolProvider({
      commands: () => [command],
      revision: (item) => commandRecipientRevision(item, config),
      operations: createLookup({
        webhook: { ...operation, owner: { kind: 'core' } },
      }),
    })
    const [tool] = await provider.tools({
      ...toolContext('writer'),
      modelId: 'model',
    })
    const execute = () =>
      tool!.execute(
        { text: 'note' },
        { signal, toolCallId: 'webhook-call', outputLimitCharacters: 100 }
      )
    await expect(execute()).resolves.toBe('received')
    expect(fetchWebhook).toHaveBeenCalledExactlyOnceWith(
      'https://before.test',
      expect.objectContaining({ method: 'POST', body: 'note' })
    )
    config.variableValues.hook = 'https://after.test'
    await expect(execute()).rejects.toThrow(
      'The command changed during this turn'
    )
    expect(fetchWebhook).toHaveBeenCalledTimes(1)
  })

  it('binds both kinds of AI command to their local HTTP access', () => {
    for (const operationId of ['core.aiTask', 'core.profileTask']) {
      const command = mockCommand({ operationId })
      const withLocalAccess = {
        ...DEFAULT_USER_CONFIG,
        tools: {
          sources: {},
          httpLocal: {
            commands: {
              [command.id]: { access: { loopback: 'allow' as const } },
            },
          },
        },
      }
      expect(commandRecipientRevision(command, withLocalAccess)).not.toBe(
        commandRecipientRevision(command, DEFAULT_USER_CONFIG)
      )
    }
  })

  it('labels a command that can delegate to a profile as a source of personal data', async () => {
    const command = mockCommand({ operationId: 'core.aiTask' })
    const provider = createCommandToolProvider({
      commands: () => [command],
      operations: createLookup({ 'core.aiTask': mockTool() }),
    })
    const [tool] = await provider.tools({
      ...toolContext('writer'),
      modelId: 'model',
    })
    expect(tool?.readsPersonalData).toBe(true)
  })

  it('preserves a wrapped plugin capability and rechecks the plugin switch at execution', async () => {
    const command = mockCommand({ operationId: 'test.read' })
    const operation = mockTool({
      owner: { kind: 'plugin', pluginId: 'test' },
      plugin: { revision: 'test', capabilities: ['notes'] },
    })
    const request = { ...toolContext('writer'), modelId: 'model' }
    const provider = createCommandToolProvider({
      commands: () => [command],
      operations: createLookup({ 'test.read': operation }),
    })
    const disabled = {
      ...request.scope,
      catalog: { sources: { 'plugin:test': { isEnabled: false } } },
    }
    let current = request.scope
    const [tool] = await provider.tools({
      ...request,
      getCurrentScope: () => current,
    })
    expect(tool?.capabilities).toEqual(['notes'])
    current = disabled
    expect(await provider.tools({ ...request, scope: disabled })).toEqual([])
    await expect(
      tool?.execute(
        {},
        { signal, toolCallId: 'c1', outputLimitCharacters: 100 }
      )
    ).rejects.toThrow('operation is no longer available')
    expect(operation.run).not.toHaveBeenCalled()
  })

  it('refuses a wrapped plugin replaced after the initial execution check', async () => {
    const command = mockCommand({ operationId: 'test.run' })
    const original = mockTool({
      owner: { kind: 'plugin', pluginId: 'test' },
      plugin: { revision: 'first', capabilities: [] },
    })
    const replacement = {
      ...original,
      plugin: { revision: 'second', capabilities: [] },
      run: vi.fn(original.run),
    }
    let operation = original
    let onScopeRead = () => {}
    const request = toolContext('writer')
    const provider = createCommandToolProvider({
      commands: () => [command],
      operations: { get: () => operation },
    })
    const [tool] = await provider.tools({
      ...request,
      modelId: 'model',
      getCurrentScope: () => {
        onScopeRead()
        return request.scope
      },
    })
    onScopeRead = () =>
      queueMicrotask(() => {
        operation = replacement
      })
    await expect(
      tool!.execute(
        {},
        { signal, toolCallId: 'queued', outputLimitCharacters: 100 }
      )
    ).rejects.toThrow('The command operation is no longer available')
    expect(original.run).not.toHaveBeenCalled()
    expect(replacement.run).not.toHaveBeenCalled()
  })

  it('treats LLM preprocessing as an external effect of a local operation', async () => {
    const command = mockCommand({
      isLlmPreTransformEnabled: true,
      llmPreTransformPrompt: 'Summarize',
    })
    const provider = createCommandToolProvider({
      commands: () => [command],
      operations: createLookup({
        script: mockTool({
          annotations: { readOnlyHint: true, openWorldHint: false },
        }),
      }),
    })
    const [tool] = await provider.tools({
      ...toolContext('p1'),
      modelId: 'model',
    })
    expect(tool?.annotations.openWorldHint).toBe(true)
  })

  it('offers nothing with the commands off or none picked', async () => {
    const provider = createCommandToolProvider({
      commands: () => [mockCommand()],
      operations: createLookup(),
    })

    expect(
      await provider.tools({
        ...toolContext('p1', profileSettings({ commandIds: [] })),
        modelId: 'm1',
      })
    ).toEqual([])

    expect(
      await provider.tools({
        ...toolContext('p1', profileSettings({ isOff: true })),
        modelId: 'm1',
      })
    ).toEqual([])
  })

  it('offers only explicitly selected commands', async () => {
    const cmd1 = mockCommand({ id: 'cmd-1', name: 'Command 1' })
    const cmd2 = mockCommand({ id: 'cmd-2', name: 'Command 2' })
    const provider = createCommandToolProvider({
      commands: () => [cmd1, cmd2],
      operations: createLookup(),
    })

    const tools = await provider.tools({
      ...toolContext('p1', profileSettings({ commandIds: ['cmd-1'] })),
      modelId: 'm1',
    })

    expect(tools).toHaveLength(1)
    expect(tools[0]!.name).toBe(await chatToolName('cmd-1'))
    expect(tools[0]!.label).toBe('Command 1')
  })

  it('excludes other profiles core.profileTask commands by default unless explicitly picked', async () => {
    const regular = mockCommand({ id: 'reg', name: 'Regular' })
    const ownProfileCmd = mockCommand({
      id: 'own',
      name: 'Own Profile Cmd',
      operationId: 'core.profileTask',
      operationConfig: { profileId: 'p1', prompt: 'Do own', tools: [] },
    })
    const otherProfileCmd = mockCommand({
      id: 'other',
      name: 'Other Profile Cmd',
      operationId: 'core.profileTask',
      operationConfig: { profileId: 'p2', prompt: 'Do other', tools: [] },
    })
    const provider = createCommandToolProvider({
      commands: () => [regular, ownProfileCmd, otherProfileCmd],
      operations: createLookup({
        script: mockTool(),
        'core.profileTask': mockTool(),
      }),
    })

    const defaultTools = await provider.tools({
      ...toolContext('p1', undefined),
      modelId: 'm1',
    })
    expect(defaultTools.map((t) => t.label)).toEqual([
      'Regular',
      'Own Profile Cmd',
    ])

    const pickedTools = await provider.tools({
      ...toolContext('p1', profileSettings({ commandIds: ['other'] })),
      modelId: 'm1',
    })
    expect(pickedTools.map((t) => t.label)).toEqual(['Other Profile Cmd'])
  })

  it('skips commands without a description or with blank description', async () => {
    const cmdBlank = mockCommand({ id: 'cmd-1', description: '   ' })
    const cmdEmpty = mockCommand({ id: 'cmd-2', description: '' })
    const provider = createCommandToolProvider({
      commands: () => [cmdBlank, cmdEmpty],
      operations: createLookup(),
    })

    const tools = await provider.tools({
      ...toolContext('p1', profileSettings({ commandIds: ['cmd-1', 'cmd-2'] })),
      modelId: 'm1',
    })

    expect(tools).toEqual([])
  })

  it('skips disabled commands', async () => {
    const disabledCmd = mockCommand({ id: 'cmd-1', isEnabled: false })
    const provider = createCommandToolProvider({
      commands: () => [disabledCmd],
      operations: createLookup(),
    })

    const tools = await provider.tools({
      ...toolContext('p1', profileSettings({ commandIds: ['cmd-1'] })),
      modelId: 'm1',
    })

    expect(tools).toEqual([])
  })

  it('skips tools marked canRunFromChat: false', async () => {
    const restrictedTool = mockTool({ canRunFromChat: false })
    const provider = createCommandToolProvider({
      commands: () => [mockCommand({ operationId: 'restricted' })],
      operations: createLookup({ restricted: restrictedTool }),
    })

    const tools = await provider.tools({
      ...toolContext('p1', profileSettings({ commandIds: ['cmd-1'] })),
      modelId: 'm1',
    })

    expect(tools).toEqual([])
  })

  it('skips commands for other platforms', async () => {
    const linuxCmd = mockCommand({ platforms: ['linux'] })
    const provider = createCommandToolProvider({
      commands: () => [linuxCmd],
      operations: createLookup(),
      environment: () => ({ platform: 'windows', variables: {} }),
    })

    const tools = await provider.tools({
      ...toolContext('p1', profileSettings({ commandIds: ['cmd-1'] })),
      modelId: 'm1',
    })

    expect(tools).toEqual([])
  })

  it('skips commands whose tool is missing or unavailable', async () => {
    const unavailableTool = mockTool({
      getUnavailableReasonKey: () => 'operations.billingSignInRequired',
    })
    const warn = vi.fn()
    const provider = createCommandToolProvider({
      commands: () => [
        mockCommand({ id: 'cmd-1', operationId: 'missing' }),
        mockCommand({ id: 'cmd-2', operationId: 'unavailable' }),
      ],
      operations: createLookup({ unavailable: unavailableTool }),
      warn,
    })

    const tools = await provider.tools({
      ...toolContext('p1', profileSettings({ commandIds: ['cmd-1', 'cmd-2'] })),
      modelId: 'm1',
    })

    expect(tools).toEqual([])
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(
        'Tool "missing" for command "Test Command" not found'
      )
    )
  })

  it('stops a command at the shared run limit', async () => {
    vi.useFakeTimers()
    try {
      let toolSignal: AbortSignal | undefined
      const run = vi.fn(async (call: { signal: AbortSignal }) => {
        toolSignal = call.signal
        return new Promise<{ ok: boolean }>(() => {})
      })
      const provider = createCommandToolProvider({
        commands: () => [mockCommand()],
        operations: createLookup({ script: mockTool({ run }) }),
        runLimitSec: () => 5,
      })
      const [chatTool] = await provider.tools({
        ...toolContext('p1', profileSettings()),
        modelId: 'm1',
      })
      const result = chatTool!.execute(
        { text: 'hello' },
        { signal, toolCallId: 'call-1', outputLimitCharacters: 20_000 }
      )
      const rejection = expect(result).rejects.toThrow(
        'The command did not finish within 5 s and was stopped'
      )
      await vi.advanceTimersByTimeAsync(5000)
      await rejection
      expect(toolSignal?.aborted).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('executes an adapted command successfully', async () => {
    const run = vi.fn(async () => ({ ok: true, content: 'Done executing' }))
    const tool = mockTool({ run })
    const command = mockCommand({
      id: 'cmd-exec',
      name: 'Exec Command',
      description: 'Executes things',
      operationConfig: { command: 'echo hi' },
    })
    const provider = createCommandToolProvider({
      commands: () => [command],
      operations: createLookup({ script: tool }),
    })

    const [chatTool] = await provider.tools({
      ...toolContext('p1', profileSettings({ commandIds: ['cmd-exec'] })),
      modelId: 'm1',
    })

    expect(chatTool).toBeDefined()
    expect(chatTool!.name).toBe(await chatToolName('cmd-exec'))
    expect(chatTool!.label).toBe('Exec Command')
    expect(chatTool!.description).toBe('Executes things')

    const result = await chatTool!.execute(
      { text: 'hello' },
      { signal, toolCallId: 'call-1', outputLimitCharacters: 20_000 }
    )

    expect(result).toBe('Done executing')
    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({
        input: { text: 'hello' },
        source: 'chat',
        command: {
          id: 'cmd-exec',
          name: 'Exec Command',
          isOutputLogged: false,
        },
      })
    )
  })

  it('uses operation annotations and omits givesUntrustedContent only for built-in local operations', async () => {
    const localOp = mockTool({
      id: 'core.transformation',
      owner: { kind: 'core' },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    })
    const scriptOp = mockTool({
      id: 'script',
      owner: { kind: 'core' },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: true,
      },
    })
    const thirdPartyOp = mockTool({
      id: 'thirdParty.clean',
      owner: { kind: 'plugin', pluginId: 'thirdParty' },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    })
    const provider = createCommandToolProvider({
      commands: () => [
        mockCommand({
          id: 'local',
          name: 'Local',
          operationId: 'core.transformation',
        }),
        mockCommand({ id: 'sh', name: 'Script', operationId: 'script' }),
        mockCommand({
          id: 'tp',
          name: 'Third Party',
          operationId: 'thirdParty.clean',
        }),
      ],
      operations: createLookup({
        'core.transformation': localOp,
        script: scriptOp,
        'thirdParty.clean': thirdPartyOp,
      }),
      isBuiltinPlugin: () => false,
    })

    const tools = await provider.tools({
      ...toolContext('p1', undefined),
      modelId: 'm1',
    })
    const byLabel = new Map(tools.map((t) => [t.label, t]))

    expect(byLabel.get('Local')?.annotations).toEqual({
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: false,
    })
    expect(byLabel.get('Local')?.givesUntrustedContent).toBeUndefined()

    expect(byLabel.get('Script')?.annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: true,
      openWorldHint: true,
    })
    expect(byLabel.get('Script')?.givesUntrustedContent).toBe(true)

    // Third-party plugin annotations are untrusted
    expect(byLabel.get('Third Party')?.annotations).toEqual({})
    expect(byLabel.get('Third Party')?.givesUntrustedContent).toBe(true)
  })
})
