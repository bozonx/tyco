import { toolContext } from '../../test/chat-tool-context'
import { describe, expect, it, vi } from 'vitest'

import type { CommandConfig } from '@tyco/shared'
import type { RegisteredOperation } from '../operations/operation-types'
import {
  CURRENT_TIME_TOOL,
  createDebugChatToolProvider,
  isDebugChatToolsEnabled,
} from './debug-chat-tools'
import {
  adaptCommand,
  adaptRegisteredOperation,
  chatToolName,
  toolResultForModel,
} from './registered-operation-adapter'
import { COMMAND_TOOL } from './tool-catalog'

const signal = new AbortController().signal

describe('registered-operation-adapter', () => {
  it('keeps sanitized and truncated tool IDs distinct and provider-compatible', async () => {
    const ids = [
      'core.copy',
      'core_copy',
      'a'.repeat(100) + 'x',
      'a'.repeat(100) + 'y',
      '',
      '工具',
    ]
    const names = await Promise.all(ids.map(chatToolName))
    expect(new Set(names).size).toBe(ids.length)
    for (const name of names) expect(name).toMatch(/^[a-zA-Z0-9_-]{1,64}$/)
    expect(await chatToolName(ids[0])).toBe(names[0])
  })

  it('turns a tool result into what the model reads', () => {
    expect(toolResultForModel({ ok: true, content: 'out' })).toBe('out')
    expect(toolResultForModel({ ok: true, message: 'Copied' })).toBe('Copied')
    expect(toolResultForModel({ ok: true })).toBe('Done')
    expect(() => toolResultForModel({ ok: false, message: 'Boom' })).toThrow(
      'Boom'
    )
    expect(() => toolResultForModel({ ok: true, cancelled: true })).toThrow(
      'cancelled'
    )
  })

  it('calls the tool as a chat command with its settings', async () => {
    const run = vi.fn<RegisteredOperation['run']>(async () => ({
      ok: true,
      content: 'HELLO',
    }))
    const tool: RegisteredOperation = {
      id: 'text.upper',
      labelKey: 'operations.upper',
      icon: 'mdi:format-letter-case-upper',
      owner: { kind: 'core' },
      description: 'Upper-cases a text',
      inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
      baseConfig: () => ({ locale: 'en', strict: false }),
      run,
    }

    const definition = await adaptRegisteredOperation(tool, {
      source: { kind: 'core', id: 'debug' },
      annotations: { readOnlyHint: true, openWorldHint: false },
      config: { strict: true },
    })

    expect(definition).toMatchObject({
      name: await chatToolName('text.upper'),
      source: { kind: 'core', id: 'debug' },
      annotations: { readOnlyHint: true, openWorldHint: false },
      labelKey: 'operations.upper',
      icon: 'mdi:format-letter-case-upper',
      description: 'Upper-cases a text',
      inputSchema: tool.inputSchema,
    })
    expect(
      await definition.execute(
        { text: 'hello' },
        { signal, toolCallId: 'c1', outputLimitCharacters: 20_000 }
      )
    ).toBe('HELLO')
    expect(run).toHaveBeenCalledWith({
      input: { text: 'hello' },
      config: { locale: 'en', strict: true },
      source: 'chat',
      signal,
      isOutputRequested: true,
    })
  })

  it('adapts a user command with custom metadata and timeout', async () => {
    const run = vi.fn<RegisteredOperation['run']>(async () => ({
      ok: true,
      content: 'RESULT',
    }))
    const tool: RegisteredOperation = {
      id: 'script',
      owner: { kind: 'core' },
      description: 'Script tool',
      inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
      run,
    }
    const command: CommandConfig = {
      id: 'cmd-1',
      name: 'My Custom Script',
      description: 'Performs useful work',
      phrases: [],
      isVoiceEnabled: false,
      operationId: 'script',
      operationConfig: { command: 'echo 123' },
      isLlmArgumentParsingEnabled: false,
      outputAction: 'none',
      isOutputLogged: true,
      isAvailableExternally: false,
      isEnabled: true,
    }

    const definition = await adaptCommand(command, tool, {})
    expect(definition.source).toEqual({ kind: 'commands', id: 'commands' })
    expect(definition.catalogName).toBe('cmd-1')
    // Tyco cannot know what a command does: it may reach out and change data
    expect(definition.annotations).toEqual(COMMAND_TOOL)
    expect(definition.sourceLabel).toBe('My Custom Script')
    expect(definition.name).toBe(await chatToolName('cmd-1'))
    expect(definition.label).toBe('My Custom Script')
    expect(definition.description).toBe('Performs useful work')

    const output = await definition.execute(
      { text: 'in' },
      { signal, toolCallId: 'c1', outputLimitCharacters: 20_000 }
    )
    expect(output).toBe('RESULT')
    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({
        command: {
          id: 'cmd-1',
          name: 'My Custom Script',
          isOutputLogged: true,
        },
        source: 'chat',
        isOutputRequested: true,
      })
    )
  })

  it('applies cautious defaults for third-party plugin commands even without annotations', async () => {
    const tool: RegisteredOperation = {
      id: 'ext.run',
      owner: { kind: 'plugin', pluginId: 'ext' },
      description: 'External plugin tool',
      inputSchema: { type: 'object', properties: {} },
      run: async () => ({ ok: true, content: 'ok' }),
    }
    const command: CommandConfig = {
      id: 'cmd-ext',
      name: 'External',
      description: 'Runs external tool',
      phrases: [],
      isVoiceEnabled: false,
      operationId: 'ext.run',
      operationConfig: {},
      isLlmArgumentParsingEnabled: false,
      outputAction: 'none',
      isOutputLogged: false,
      isAvailableExternally: false,
      isEnabled: true,
    }

    const definition = await adaptCommand(command, tool, { isThirdParty: true })
    expect(definition.annotations).toEqual({})
  })
})

describe('debug-chat-tools', () => {
  it('are offered only in a development build that asks for them', () => {
    expect(
      isDebugChatToolsEnabled({ DEV: true, VITE_DEBUG_CHAT_TOOLS: 'true' })
    ).toBe(true)
    expect(
      isDebugChatToolsEnabled({ DEV: false, VITE_DEBUG_CHAT_TOOLS: 'true' })
    ).toBe(false)
    expect(isDebugChatToolsEnabled({ DEV: true })).toBe(false)
  })

  it('tell the time and fail on an unknown zone', async () => {
    const [tool] = await createDebugChatToolProvider().tools({
      ...toolContext(null),
      modelId: 'm',
    })
    expect(tool.name).toBe(await chatToolName('get_current_time'))
    expect(
      await tool.execute(
        { timeZone: 'UTC' },
        { signal, toolCallId: 'c1', outputLimitCharacters: 20_000 }
      )
    ).toMatch(/UTC|Coordinated Universal Time/)
    await expect(
      tool.execute(
        { timeZone: 'Mars/Olympus' },
        { signal, toolCallId: 'c2', outputLimitCharacters: 20_000 }
      )
    ).rejects.toThrow('Unknown time zone')
    expect(CURRENT_TIME_TOOL.inputSchema.type).toBe('object')
  })

  it('ask first, to try the approval', async () => {
    const [tool] = await createDebugChatToolProvider().tools({
      ...toolContext(null),
      modelId: 'm',
    })
    expect(tool.defaultPolicy).toBe('ask')
  })
})
