import type { AiProfile } from '@tyco/shared'
import { expect, it, vi } from 'vitest'

import { createAiCommandOperation } from '../ai-commands/ai-command-operation'
import { createChatToolPolicy } from '../chat-tools/chat-tool-policy'
import { createChatToolRegistry } from '../chat-tools/chat-tool-registry'
import { createCommandToolProvider } from '../chat-tools/command-tools'
import { createSystemToolProvider } from '../chat-tools/system-tools'
import { commandToolRef, toolCallContextOf } from '../chat-tools/tool-catalog'
import { chatToolName } from '../chat-tools/tool-name'
import { commandRecipientRevision } from '../commands/command-revision'
import { createCommand } from '../commands/command-config'
import { runCommandTest } from '../commands/command-test-run'
import { testOperations } from '../operations/testing'
import type { LlmStreamEvent } from '../llm/llm-client'
import { createProfileCommandRuntime } from './profile-command-runtime'

const baseCommand = {
  ...createCommand('core.profileTask', 'review'),
  operationConfig: {
    profileId: 'writer',
    vaultId: 'work',
    prompt: 'Review {{TEXT}} and {{SELECTION}}',
    modelId: 'override',
    tools: [],
  },
}

it.each([
  { memoryMode: 'auto', commandMemoryMode: undefined, memoryReads: 1 },
  { memoryMode: 'off', commandMemoryMode: undefined, memoryReads: 0 },
  { memoryMode: 'auto', commandMemoryMode: 'off', memoryReads: 0 },
] as const)(
  'uses the profile instructions with $memoryMode memory ($commandMemoryMode in the command) and the command model',
  async ({ memoryMode, commandMemoryMode, memoryReads }) => {
    const command = {
      ...baseCommand,
      operationConfig: {
        ...baseCommand.operationConfig,
        ...(commandMemoryMode ? { memoryMode: commandMemoryMode } : {}),
      },
    }
    const profile: AiProfile = {
      id: 'writer',
      name: 'Writer',
      modelId: 'profile-model',
      temperature: 1.5,
      createdAt: 1,
      updatedAt: 1,
      projectPermissions: {},
      memoryMode,
    }
    const loadProfile = vi.fn(async () => profile)
    const readCoreMemory = vi.fn(async () => 'Memory marker')
    const stream = vi.fn(async function* (): AsyncGenerator<LlmStreamEvent> {
      yield { type: 'text', text: 'Reviewed' }
    })
    const commands = () => [command]
    const runtime = createProfileCommandRuntime({
      loadProfile,
      readSoul: async () => 'SOUL marker',
      readCoreMemory,
      commands,
      catalog: () => undefined,
      isWorkspaceAttached: () => true,
      modelId: (config) => config.modelId,
      providers: () => [],
    })
    const operation = createAiCommandOperation(
      {
        stream,
        instructions: () => 'App instructions',
        defaultMaxSteps: () => 2,
        commands,
        getUnavailableReasonKey: () => undefined,
        describeError: String,
      },
      runtime.operation
    )
    const call = {
      source: 'launcher' as const,
      command: { id: command.id, name: command.name, isOutputLogged: false },
      config: command.operationConfig,
      input: { text: 'input' },
      context: { selectionText: 'selection' },
      isQuiet: true,
      signal: new AbortController().signal,
      isOutputRequested: true,
    }

    await expect(operation.run(call)).resolves.toMatchObject({
      ok: true,
      content: 'Reviewed',
    })
    expect(loadProfile).toHaveBeenCalledWith('work:writer')
    expect(readCoreMemory).toHaveBeenCalledTimes(memoryReads)
    const system = expect.stringContaining('Review input and selection')
    expect(stream).toHaveBeenCalledWith(
      'aiTask',
      expect.objectContaining({ system }),
      expect.objectContaining({ modelId: 'override' })
    )
    expect(stream).toHaveBeenCalledWith(
      'aiTask',
      expect.objectContaining({
        system: expect.stringContaining('SOUL marker'),
      }),
      expect.anything()
    )

    const preview = () =>
      runCommandTest(
        command,
        'test input',
        testOperations({}, [operation]),
        {
          saveCommand: async () => command,
          newRunId: () => 'profile-preview',
          executeScriptAction: async () => {
            throw new Error('Unexpected script in profile preview')
          },
          cancelScriptAction: async () => false,
        },
        call.signal
      )
    await expect(preview()).resolves.toEqual({
      kind: 'output',
      output: 'Reviewed',
    })
    expect(stream).toHaveBeenLastCalledWith(
      'aiTask',
      expect.objectContaining({
        system: expect.stringContaining('Review test input and test input'),
      }),
      expect.anything()
    )

    loadProfile.mockRejectedValueOnce(new Error('Profile has moved'))
    await expect(preview()).resolves.toMatchObject({
      kind: 'error',
      messageKey: 'operations.profileTaskUnavailable',
    })
    expect(stream).toHaveBeenCalledTimes(2)
  }
)

it('runs only granted tools with the prepared profile command scope', async () => {
  const child = { ...createCommand('script', 'child'), isEnabled: true }
  let command = {
    ...baseCommand,
    isEnabled: true,
    operationConfig: {
      ...baseCommand.operationConfig,
      tools: [commandToolRef(child.id, commandRecipientRevision(child))],
    },
  }
  const profile: AiProfile = {
    id: 'writer',
    name: 'Writer',
    createdAt: 1,
    updatedAt: 1,
    projectPermissions: {},
    memoryMode: 'off',
  }
  const commands = () => [command, child]
  const run = vi.fn(async () => ({ ok: true, content: 'child result' }))
  const providers = [
    createCommandToolProvider({
      commands,
      operations: {
        get: () => ({
          id: 'script',
          owner: { kind: 'core' },
          description: 'Runs a script',
          inputSchema: { type: 'object', properties: {} },
          run,
        }),
      },
    }),
    createSystemToolProvider({
      details: async () => {
        throw new Error('Unexpected system call')
      },
    }),
  ]
  const { operation } = createProfileCommandRuntime({
    commands,
    loadProfile: async () => profile,
    readSoul: async () => '',
    readCoreMemory: async () => '',
    catalog: () => undefined,
    isWorkspaceAttached: () => true,
    modelId: () => 'model',
    providers: () => providers,
  })
  const signal = new AbortController().signal
  const prepared = await operation.prepare(command.operationConfig, {
    command: { id: command.id, name: command.name, isOutputLogged: false },
    config: command.operationConfig,
    input: {},
    signal,
    source: 'launcher',
    isOutputRequested: true,
  })
  expect(prepared).toBeDefined()
  const { scope } = prepared!.profile
  const callContext = toolCallContextOf(scope)
  expect(callContext).toEqual({
    kind: 'profileCommand',
    profileId: 'work:writer',
    commandId: command.id,
  })
  const registry = createChatToolRegistry({
    providers: () => prepared!.providers,
    policy: createChatToolPolicy({ canAsk: false }),
  })
  const set = await registry.resolve({
    profileId: scope.profileId,
    scope,
    callContext,
    modelId: 'model',
    getCurrentScope: prepared!.getCurrentScope,
  })
  const name = await chatToolName(child.id)
  expect(Object.keys(set!.tools)).toEqual([name])
  const execute = () =>
    set!.tools[name]!.execute!(
      {},
      {
        toolCallId: 'child-call',
        messages: [],
        abortSignal: signal,
        context: undefined,
      }
    )
  await expect(execute()).resolves.toBe('child result')
  command = {
    ...command,
    operationConfig: { ...command.operationConfig, tools: [] },
  }
  await expect(execute()).rejects.toThrow(
    'The tool permissions changed during this turn'
  )
  expect(run).toHaveBeenCalledTimes(1)
})
