import type { AiProfile } from '@tyco/shared'
import { expect, it, vi } from 'vitest'

import { createAiCommandOperation } from '../ai-commands/ai-command-operation'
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
