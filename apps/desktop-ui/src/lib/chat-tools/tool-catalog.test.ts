import type { ProfileToolSettings } from '@tyco/shared'
import { describe, expect, it } from 'vitest'

import { CREATE_PROJECT_TOOL } from './project-tools'
import {
  COMMAND_TOOL,
  COMMANDS_SOURCE,
  DELETE_TOOL,
  FILES_SOURCE,
  HTTP_REQUEST_TOOL,
  MEMORY_SOURCE,
  READ_ONLY_TOOL,
  REPLY_BLOCKS_SOURCE,
  WEB_READ_TOOL,
  WEB_SOURCE,
  WRITE_TOOL,
  defaultToolPolicy,
  effectiveToolPolicy,
  effectiveToolState,
  isDestructiveTool,
  isOpenWorldTool,
  isReadOnlyTool,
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
import { toolHintBadges } from './tool-catalog-entries'

const settings = (
  patch: Partial<ProfileToolSettings> = {}
): ProfileToolSettings => ({ sources: {}, tools: {}, ...patch })

const webFetch: CatalogTool = {
  source: WEB_SOURCE,
  name: 'web_fetch',
  annotations: WEB_READ_TOOL,
}
const plugin = (
  isThirdParty: boolean,
  annotations: CatalogTool['annotations']
) => ({
  source: { kind: 'plugin' as const, id: 'notes' },
  name: 'append',
  annotations,
  ...(isThirdParty ? { isThirdParty } : {}),
})

describe('tool catalog', () => {
  it('keeps project creation off in commands even when whitelisted', () => {
    const tools = [
      {
        sourceKind: 'core' as const,
        sourceId: 'projects',
        toolName: 'create_project',
      },
    ]
    expect(
      toolStateIn(
        { kind: 'aiCommand', commandId: 'agent', tools, catalog: undefined },
        CREATE_PROJECT_TOOL
      )
    ).toBe('off')
    expect(
      toolStateIn(
        {
          kind: 'profileCommand',
          profileId: 'writer',
          commandId: 'agent',
          tools,
          catalog: undefined,
        },
        CREATE_PROJECT_TOOL
      )
    ).toBe('off')
  })

  it('builds keys that cannot be confused by the separator', () => {
    expect(sourceKey(WEB_SOURCE)).toBe('core:web')
    expect(toolKey(WEB_SOURCE, 'web_fetch')).toBe('core:web:web_fetch')
    expect(toolKey({ kind: 'mcp', id: 'srv' }, 'a:b%c')).toBe(
      'mcp:srv:a%3Ab%25c'
    )
  })

  it('runs a read-only tool freely, open world or not, and asks for the rest', () => {
    expect(defaultToolPolicy(webFetch)).toBe('allow')
    expect(
      defaultToolPolicy({ ...webFetch, annotations: READ_ONLY_TOOL })
    ).toBe('allow')
    expect(defaultToolPolicy({ ...webFetch, annotations: WRITE_TOOL })).toBe(
      'ask'
    )
    expect(defaultToolPolicy({ ...webFetch, annotations: {} })).toBe('ask')
    expect(
      defaultToolPolicy({
        ...webFetch,
        annotations: WRITE_TOOL,
        defaultPolicy: 'allow',
      })
    ).toBe('allow')
  })

  it('never lowers the policy by annotations a third party declares', () => {
    expect(defaultToolPolicy(plugin(false, READ_ONLY_TOOL))).toBe('allow')
    expect(defaultToolPolicy(plugin(true, READ_ONLY_TOOL))).toBe('ask')
    expect(
      defaultToolPolicy({
        source: COMMANDS_SOURCE,
        name: 'x',
        annotations: READ_ONLY_TOOL,
      })
    ).toBe('ask')
  })

  it('has the core, plugin and command sources on, every command too', () => {
    expect(effectiveToolState(undefined, undefined, webFetch)).toBe('allow')
    expect(
      effectiveToolState(undefined, undefined, plugin(false, READ_ONLY_TOOL))
    ).toBe('allow')
    const command = {
      source: COMMANDS_SOURCE,
      name: 'notes',
      annotations: COMMAND_TOOL,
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
        withToolState(undefined, plugin(false, READ_ONLY_TOOL), 'allow'),
        plugin(false, READ_ONLY_TOOL)
      )
    ).toBe('off')
  })

  it('leaves the file tools to the project permissions', () => {
    const readFile = {
      source: FILES_SOURCE,
      name: 'read_file',
      annotations: READ_ONLY_TOOL,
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
      toolStateIn(on, {
        source: REPLY_BLOCKS_SOURCE,
        name: 'x',
        annotations: READ_ONLY_TOOL,
      })
    ).toBe('allow')
    for (const source of [FILES_SOURCE, MEMORY_SOURCE, COMMANDS_SOURCE])
      expect(
        toolStateIn(on, { source, name: 'x', annotations: READ_ONLY_TOOL })
      ).toBe('off')
    expect(toolStateIn(on, plugin(false, READ_ONLY_TOOL))).toBe('off')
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
      toolStateIn(scope, {
        source: MEMORY_SOURCE,
        name: 'x',
        annotations: WRITE_TOOL,
      })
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
    expect(toolStateIn(scope, plugin(true, COMMAND_TOOL))).toBe('allow')
    expect(
      toolStateIn(
        {
          ...scope,
          catalog: { sources: { 'plugin:notes': { isEnabled: false } } },
        },
        plugin(true, COMMAND_TOOL)
      )
    ).toBe('off')
    expect(
      toolStateIn(scope, {
        source: FILES_SOURCE,
        name: 'read_file',
        annotations: READ_ONLY_TOOL,
      })
    ).toBe('off')
    expect(toolCallContextOf(scope)).toEqual({
      kind: 'aiCommand',
      commandId: 'agent',
    })
  })

  it('reads MCP annotations with the cautious MCP defaults', () => {
    expect(isReadOnlyTool({})).toBe(false)
    expect(isDestructiveTool({})).toBe(true)
    expect(isOpenWorldTool({})).toBe(true)
    // a read-only tool deletes nothing, whatever it says
    expect(
      isDestructiveTool({ readOnlyHint: true, destructiveHint: true })
    ).toBe(false)
    expect(isDestructiveTool(WRITE_TOOL)).toBe(false)
    expect(isOpenWorldTool(READ_ONLY_TOOL)).toBe(false)
    expect(isOpenWorldTool(COMMAND_TOOL)).toBe(true)
  })

  it('badges what a tool does to the data and whether it reaches out', () => {
    const keys = (annotations: Parameters<typeof toolHintBadges>[0]) =>
      toolHintBadges(annotations).map((badge) => badge.labelKey)
    expect(keys(READ_ONLY_TOOL)).toEqual(['toolPermissions.hintReadOnly'])
    expect(keys(WEB_READ_TOOL)).toEqual([
      'toolPermissions.hintReadOnly',
      'toolPermissions.hintOpenWorld',
    ])
    expect(keys(HTTP_REQUEST_TOOL)).toEqual([
      'toolPermissions.hintDestructive',
      'toolPermissions.hintOpenWorld',
    ])
    expect(keys(WRITE_TOOL)).toEqual(['toolPermissions.hintWrite'])
    expect(toolHintBadges(DELETE_TOOL).map((badge) => badge.isWarning)).toEqual(
      [true]
    )
  })
})
