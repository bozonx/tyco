import { TEXT_INPUT_SCHEMA } from '@tyco/plugin-sdk'
import type { PluginEntryConfig } from '@tyco/shared'
import { describe, expect, it } from 'vitest'

import { testOperations } from '../operations/testing'
import type { OperationDefinition } from '../operations/operation-types'
import {
  isPluginVoiceCommandId,
  pluginVoiceCommandId,
  pluginVoiceCommands,
} from './plugin-voice-commands'
import { compileVoiceRoutes, resolveVoice } from './voice-resolver'

const tool = (
  id: string,
  extra: Partial<OperationDefinition> = {}
): OperationDefinition => ({
  id,
  description: 'Test tool',
  inputSchema: TEXT_INPUT_SCHEMA,
  run: () => Promise.resolve({ ok: true }),
  ...extra,
})

function registry() {
  const operations = testOperations()
  operations.registerPluginOperations('FastNote', [
    tool('write', { voicePhrasesKey: 'phrases.write', labelKey: 'label' }),
    tool('append'),
  ])
  return operations
}

const MESSAGES: Record<string, string[]> = {
  'phrases.write': ['note;take a note', 'заметка', 'note'],
}

const commandsOf = (plugins?: Record<string, PluginEntryConfig>) =>
  pluginVoiceCommands({
    operations: registry(),
    plugins,
    messagesOf: (key) => MESSAGES[key] ?? [],
    labelOf: (item) => `Label of ${item.id}`,
  })

describe('plugin voice commands', () => {
  it('speaks an operation with its phrases in every locale by default', () => {
    const [command, ...rest] = commandsOf()
    expect(rest).toEqual([])
    expect(command).toMatchObject({
      id: pluginVoiceCommandId('FastNote.write'),
      name: 'Label of FastNote.write',
      operationId: 'FastNote.write',
      operationConfig: {},
      phrases: ['note', 'take a note', 'заметка'],
      isVoiceEnabled: true,
      isEnabled: true,
    })
    expect(isPluginVoiceCommandId(command!.id)).toBe(true)
  })

  it('takes the phrases the user set and drops empty lines', () => {
    const [command] = commandsOf({
      FastNote: {
        isEnabled: true,
        settings: {},
        voice: { write: { isEnabled: true, phrases: [' memo ', '', 'memo'] } },
      },
    })
    expect(command?.phrases).toEqual(['memo'])
  })

  it('brings nothing when the user turned the voice call off', () => {
    expect(
      commandsOf({
        FastNote: {
          isEnabled: true,
          settings: {},
          voice: { write: { isEnabled: false, phrases: [] } },
        },
      })
    ).toEqual([])
  })

  it('is resolved like any voice command', () => {
    const operations = registry()
    const routes = compileVoiceRoutes(commandsOf(), operations)
    const result = resolveVoice(routes, 'заметка купить молоко')
    expect(result.kind).toBe('match')
    expect(result.candidates[0]).toMatchObject({
      commandId: pluginVoiceCommandId('FastNote.write'),
      text: 'купить молоко',
    })
  })
})
