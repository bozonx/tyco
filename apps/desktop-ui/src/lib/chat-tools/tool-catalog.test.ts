import type { CommandConfig, ProfileToolSettings } from '@tyco/shared'
import { describe, expect, it } from 'vitest'

import { createCommand } from '../commands/command-config'

import {
  COMMANDS_SOURCE,
  FILES_SOURCE,
  MEMORY_SOURCE,
  REPLY_BLOCKS_SOURCE,
  WEB_SOURCE,
  commandRisk,
  defaultToolPolicy,
  effectiveToolPolicy,
  effectiveToolState,
  highestRisk,
  sourceKey,
  toolCallContextOf,
  toolKey,
  toolStateIn,
  withPickedCommands,
  withSourceState,
  sourceState,
  isCommandPicked,
  withSourceEnabled,
  withSourceAvailable,
  withToolAvailable,
  isToolAvailable,
  withToolState,
  type CatalogTool,
} from './tool-catalog'

const settings = (
  patch: Partial<ProfileToolSettings> = {}
): ProfileToolSettings => ({ sources: {}, tools: {}, ...patch })

const webFetch: CatalogTool = {
  source: WEB_SOURCE,
  name: 'web_fetch',
  risk: 'read',
}
const plugin = (isThirdParty: boolean, risk: CatalogTool['risk']) => ({
  source: { kind: 'plugin' as const, id: 'notes' },
  name: 'append',
  risk,
  ...(isThirdParty ? { isThirdParty } : {}),
})

describe('tool catalog', () => {
  it('builds keys that cannot be confused by the separator', () => {
    expect(sourceKey(WEB_SOURCE)).toBe('core:web')
    expect(toolKey(WEB_SOURCE, 'web_fetch')).toBe('core:web:web_fetch')
    expect(toolKey({ kind: 'mcp', id: 'srv' }, 'a:b%c')).toBe(
      'mcp:srv:a%3Ab%25c'
    )
  })

  it('takes the default policy from the risk', () => {
    expect(defaultToolPolicy(webFetch)).toBe('allow')
    expect(defaultToolPolicy({ ...webFetch, risk: 'write' })).toBe('ask')
    expect(defaultToolPolicy({ ...webFetch, risk: 'external' })).toBe('ask')
    expect(
      defaultToolPolicy({ ...webFetch, risk: 'write', defaultPolicy: 'allow' })
    ).toBe('allow')
  })

  it('never lowers the policy by a risk a third party declares', () => {
    expect(defaultToolPolicy(plugin(false, 'read'))).toBe('allow')
    expect(defaultToolPolicy(plugin(true, 'read'))).toBe('ask')
    expect(
      defaultToolPolicy({ source: COMMANDS_SOURCE, name: 'x', risk: 'read' })
    ).toBe('ask')
  })

  it('has the core, plugin and command sources on, every command too', () => {
    expect(effectiveToolState(undefined, undefined, webFetch)).toBe('allow')
    expect(
      effectiveToolState(undefined, undefined, plugin(false, 'read'))
    ).toBe('allow')
    const command = {
      source: COMMANDS_SOURCE,
      name: 'notes',
      risk: 'external',
    } as const
    expect(effectiveToolState(undefined, settings(), command)).toBe('ask')
    expect(
      effectiveToolState(
        undefined,
        settings({ pickedCommandIds: ['other'] }),
        command
      )
    ).toBe('off')
    expect(
      effectiveToolState(
        undefined,
        settings({ pickedCommandIds: ['notes'] }),
        command
      )
    ).toBe('ask')
    const off = withSourceEnabled(undefined, COMMANDS_SOURCE, false)
    expect(effectiveToolState(undefined, off, command)).toBe('off')
  })

  it('follows the profile, then the catalog', () => {
    const off = withSourceEnabled(undefined, WEB_SOURCE, false)
    expect(effectiveToolState(undefined, off, webFetch)).toBe('off')
    const asking = withToolState(undefined, webFetch, 'ask')
    expect(effectiveToolPolicy(undefined, asking, webFetch)).toBe('ask')
    const toolOff = withToolState(undefined, webFetch, 'off')
    expect(effectiveToolPolicy(undefined, toolOff, webFetch)).toBeUndefined()
    // a plugin off everywhere is off in every profile
    const catalog = { sources: { 'plugin:notes': { isEnabled: false } } }
    expect(
      effectiveToolState(
        catalog,
        withToolState(undefined, plugin(false, 'read'), 'allow'),
        plugin(false, 'read')
      )
    ).toBe('off')
  })

  it('leaves the file tools to the project permissions', () => {
    const readFile = {
      source: FILES_SOURCE,
      name: 'read_file',
      risk: 'read',
      defaultPolicy: 'allow',
    } as const
    const asking = settings({ tools: { 'core:files:read_file': 'ask' } })
    expect(effectiveToolState(undefined, asking, readFile)).toBe('allow')
    const off = withSourceEnabled(undefined, FILES_SOURCE, false)
    expect(effectiveToolState(undefined, off, readFile)).toBe('allow')
    // switched off everywhere, they are off in every profile
    const catalog = { sources: { 'core:files': { isEnabled: false } } }
    expect(effectiveToolState(catalog, undefined, readFile)).toBe('off')
  })

  it('keeps only the differences from the defaults', () => {
    expect(withSourceEnabled(undefined, WEB_SOURCE, true).sources).toEqual({})
    expect(withToolState(undefined, webFetch, 'allow').tools).toEqual({})
    const changed = withToolState(undefined, webFetch, 'ask')
    expect(changed.tools).toEqual({ 'core:web:web_fetch': 'ask' })
    expect(withToolState(changed, webFetch, 'allow').tools).toEqual({})
    const picked = withPickedCommands(undefined, ['a'])
    expect(picked.pickedCommandIds).toEqual(['a'])
    expect(isCommandPicked(picked, 'b')).toBe(false)
    const all = withPickedCommands(picked, undefined)
    expect('pickedCommandIds' in all).toBe(false)
    expect(isCommandPicked(all, 'b')).toBe(true)
  })

  it('sets a whole source and tells its shared state', () => {
    const webSearch = { ...webFetch, name: 'web_search' } as const
    const tools = [webFetch, webSearch]
    expect(sourceState(undefined, undefined, tools)).toBe('allow')
    const asking = withSourceState(undefined, tools, 'ask')
    expect(sourceState(undefined, asking, tools)).toBe('ask')
    const mixed = withToolState(asking, webSearch, 'allow')
    expect(sourceState(undefined, mixed, tools)).toBe('mixed')
    const off = withSourceState(mixed, tools, 'off')
    expect(sourceState(undefined, off, tools)).toBe('off')
    // switching it on again keeps no stale "off"
    const back = withSourceState(off, tools, 'allow')
    expect(back?.sources).toEqual({})
    expect(back?.tools).toEqual({})
  })

  it('gives "Ask AI" the web by its switch and the helpers only', () => {
    const on = { kind: 'askAi' as const, isWebEnabled: true }
    expect(toolStateIn(on, webFetch)).toBe('allow')
    expect(toolStateIn({ ...on, isWebEnabled: false }, webFetch)).toBe('off')
    expect(
      toolStateIn(on, { source: REPLY_BLOCKS_SOURCE, name: 'x', risk: 'read' })
    ).toBe('allow')
    for (const source of [FILES_SOURCE, MEMORY_SOURCE, COMMANDS_SOURCE])
      expect(toolStateIn(on, { source, name: 'x', risk: 'read' })).toBe('off')
    expect(toolStateIn(on, plugin(false, 'read'))).toBe('off')
  })

  it('offers a tool switched off in the catalog to no profile or command', () => {
    const catalog = withToolAvailable(undefined, webFetch, false)
    expect(catalog.tools).toEqual({
      'core:web:web_fetch': { isEnabled: false },
    })
    expect(isToolAvailable(catalog, webFetch)).toBe(false)
    // "Ask AI" has its own web switch
    expect(toolStateIn({ kind: 'askAi', isWebEnabled: true }, webFetch)).toBe(
      'allow'
    )
    expect(
      toolStateIn(
        { kind: 'profile', profileId: 'p', settings: undefined, catalog },
        webFetch
      )
    ).toBe('off')
    expect(
      toolStateIn(
        {
          kind: 'aiCommand',
          commandId: 'c',
          tools: [{ sourceKind: 'core', sourceId: 'web' }],
          catalog,
        },
        webFetch
      )
    ).toBe('off')
    expect(withToolAvailable(catalog, webFetch, true).tools).toEqual({})
    const filesOff = withSourceAvailable(undefined, FILES_SOURCE, false)
    expect(
      isToolAvailable(filesOff, { source: FILES_SOURCE, name: 'read_file' })
    ).toBe(false)
    expect(withSourceAvailable(filesOff, FILES_SOURCE, true).sources).toEqual(
      {}
    )
    // the helpers cannot be switched off
    expect(
      isToolAvailable(withSourceAvailable(undefined, MEMORY_SOURCE, false), {
        source: MEMORY_SOURCE,
        name: 'x',
      })
    ).toBe(true)
  })

  it('gives a profile its memory always, the rest by its settings', () => {
    const scope = {
      kind: 'profile' as const,
      profileId: 'p',
      settings: withSourceEnabled(undefined, WEB_SOURCE, false),
      catalog: undefined,
    }
    expect(
      toolStateIn(scope, { source: MEMORY_SOURCE, name: 'x', risk: 'write' })
    ).toBe('allow')
    expect(toolStateIn(scope, webFetch)).toBe('off')
  })

  it('gives an AI command its whitelist, all allowed', () => {
    const scope = {
      kind: 'aiCommand' as const,
      commandId: 'agent',
      tools: [
        {
          sourceKind: 'core' as const,
          sourceId: 'web',
          toolName: 'web_search',
        },
        { sourceKind: 'plugin' as const, sourceId: 'notes' },
      ],
      catalog: undefined,
    }
    expect(toolStateIn(scope, { ...webFetch, name: 'web_search' })).toBe(
      'allow'
    )
    expect(toolStateIn(scope, webFetch)).toBe('off')
    expect(toolStateIn(scope, plugin(true, 'external'))).toBe('allow')
    expect(
      toolStateIn(
        {
          ...scope,
          catalog: { sources: { 'plugin:notes': { isEnabled: false } } },
        },
        plugin(true, 'external')
      )
    ).toBe('off')
    expect(
      toolStateIn(scope, {
        source: FILES_SOURCE,
        name: 'read_file',
        risk: 'read',
      })
    ).toBe('off')
    expect(toolCallContextOf(scope)).toEqual({
      kind: 'aiCommand',
      commandId: 'agent',
    })
  })

  it('rates an AI command by the riskiest tool of its whitelist', () => {
    const command = (id: string, extra: Partial<CommandConfig> = {}) =>
      ({
        id,
        operationId: 'script',
        operationConfig: {},
        ...extra,
      }) as CommandConfig
    const agent = (id: string, tools: unknown[]) =>
      command(id, { operationId: 'core.aiTask', operationConfig: { tools } })
    const commands = [
      agent('reader', []),
      command('unknown'),
      agent('web', [{ sourceKind: 'core', sourceId: 'web' }]),
      agent('mixed', [
        { sourceKind: 'commands', sourceId: 'commands', toolName: 'reader' },
        { sourceKind: 'commands', sourceId: 'commands', toolName: 'unknown' },
      ]),
      agent('loop', [
        { sourceKind: 'commands', sourceId: 'commands', toolName: 'loop' },
      ]),
      agent('empty', []),
    ]
    const lookup = {
      commands,
      whitelistOf: (item: CommandConfig) =>
        item.operationId === 'core.aiTask'
          ? (item.operationConfig.tools as never)
          : undefined,
    }
    const riskOf = (id: string) =>
      commandRisk(
        commands.find((item) => item.id === id)!,
        lookup
      )
    expect(riskOf('reader')).toBe('read')
    expect(riskOf('unknown')).toBe('external')
    // the web of an AI command has no leak protection
    expect(riskOf('web')).toBe('external')
    expect(riskOf('mixed')).toBe('external')
    expect(riskOf('loop')).toBe('read')
    expect(riskOf('empty')).toBe('read')
    expect(highestRisk(['read', 'destructive', 'write'])).toBe('destructive')
  })

  it('rates nested profile commands by their available tools and stops on cycles', () => {
    const run = (id: string) => createCommand('core.profileTask', id)
    const first = run('first')
    const second = run('second')
    const lookup = {
      commands: [first, second],
      whitelistOf: () => undefined,
      profileToolsOf: (item: CommandConfig) =>
        item.id === first.id
          ? [
              {
                source: COMMANDS_SOURCE,
                name: second.id,
                risk: 'external' as const,
              },
            ]
          : [
              {
                source: COMMANDS_SOURCE,
                name: first.id,
                risk: 'external' as const,
              },
              {
                source: FILES_SOURCE,
                name: 'write_file',
                risk: 'write' as const,
              },
            ],
    }
    expect(commandRisk(first, lookup)).toBe('write')
    expect(
      commandRisk(first, { ...lookup, profileToolsOf: () => undefined })
    ).toBe('external')
  })
})
