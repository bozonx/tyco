import { describe, expect, it } from 'vitest'

import {
  buildSettingsNavigation,
  hasSettingsPageTitle,
  isSettingsTabAvailable,
  parseSettingsTab,
  settingsNavigationItemId,
  settingsTitlesOfConfigPaths,
  settingsTabTitle,
} from './settings-navigation'

const sources = {
  translate: (key: string, params?: { name: string }) =>
    params ? `${key}: ${params.name}` : key,
  isInDevelopment: true,
  profiles: [{ id: 'writer', name: 'Writer' }],
  projects: [{ id: 'notes', name: 'Notes', isExternal: true }],
  plugins: [{ pluginId: 'case', label: 'Text case', isEnabled: false }],
}

describe('settings navigation', () => {
  it('hides profile navigation and rejects profile and project pages outside development mode', () => {
    const hiddenSources = {
      ...sources,
      isInDevelopment: false,
      isWorkspaceLoaded: false,
    }
    expect(
      buildSettingsNavigation(hiddenSources)
        .flatMap((group) => group.items)
        .some((item) => item.id === 'ai-profiles')
    ).toBe(false)
    expect(
      buildSettingsNavigation(hiddenSources).map(({ id }) => id)
    ).not.toContain('automation')
    for (const tab of [
      'ai-profiles',
      'ai-profiles:overview',
      'ai-profile:new',
      'ai-profile:writer',
      'ai-project:new',
      'ai-project:notes',
      'commands',
      'variables',
      'tools',
      'dialog',
      'correction',
      'editor',
    ]) {
      expect(isSettingsTabAvailable(tab, hiddenSources)).toBe(false)
    }
    expect(isSettingsTabAvailable('general', hiddenSources)).toBe(true)
    expect(
      buildSettingsNavigation(hiddenSources)
        .flatMap((group) => group.items)
        .some((item) => item.id === 'editor')
    ).toBe(false)
    expect(
      buildSettingsNavigation(hiddenSources)
        .flatMap((group) => group.items)
        .some((item) => item.id === 'chat')
    ).toBe(true)
    expect(
      buildSettingsNavigation(hiddenSources)
        .flatMap((group) => group.items)
        .some((item) => item.id === 'correction')
    ).toBe(false)
  })

  it('parses sections and detail pages', () => {
    expect(parseSettingsTab('llm')).toEqual({ kind: 'section', id: 'llm' })
    expect(parseSettingsTab('ai-profiles')).toEqual({ kind: 'ai-overview' })
    expect(parseSettingsTab('ai-profiles:overview')).toEqual({
      kind: 'ai-overview',
    })
    expect(parseSettingsTab('plugin:case')).toEqual({
      kind: 'plugin',
      pluginId: 'case',
    })
    expect(parseSettingsTab('ai-profile:new')).toEqual({
      kind: 'ai-profile',
      profileId: 'new',
    })
    expect(parseSettingsTab('ai-project:notes')).toEqual({
      kind: 'ai-project',
      projectId: 'notes',
    })
    expect(parseSettingsTab('plugin:')).toEqual({ kind: 'unknown' })
    expect(parseSettingsTab('nope')).toEqual({ kind: 'unknown' })
  })

  it('groups the sections and lists each plugin after all plugins', () => {
    const groups = buildSettingsNavigation(sources)
    expect(
      groups.map((group) => [group.label, group.items.map((item) => item.id)])
    ).toEqual([
      [
        'settings.actionsCategory',
        [
          'main-actions',
          'transformations',
          'styling',
          'chat-prompts',
          'languages',
          'favorites',
        ],
      ],
      [
        'settings.aiCategory',
        [
          'ai-profiles',
          'llm',
          'stt',
          'chat',
          'translations',
          'dialog',
          'correction',
        ],
      ],
      ['settings.automationCategory', ['commands', 'variables', 'tools']],
      [
        'nav.settings',
        ['account', 'general', 'global-actions', 'editor', 'history'],
      ],
      ['settings.pluginsTab', ['plugins', 'plugin:case']],
    ])
    const [allPlugins, plugin] = groups.at(-1)!.items
    expect(groups[1].items.find((item) => item.id === 'stt')?.name).toBe(
      'settings.sttNavTab'
    )
    expect(groups[0].items.find((item) => item.id === 'styling')?.name).toBe(
      'settings.stylingNavTab'
    )
    expect(
      groups[0].items.find((item) => item.id === 'transformations')?.name
    ).toBe('settings.transformationsNavTab')
    expect(allPlugins.name).toBe('settings.allPluginsTab')
    expect(plugin).toMatchObject({
      name: 'Text case',
      status: 'settings.pluginStatusOff',
      isEnabled: false,
    })
    expect(plugin.nested).toBeUndefined()
  })

  it('leaves an enabled plugin without a status', () => {
    const [, plugin] = buildSettingsNavigation({
      ...sources,
      plugins: [{ pluginId: 'case', label: 'Text case', isEnabled: true }],
    }).at(-1)!.items
    expect(plugin.status).toBeUndefined()
  })

  it('sorts plugins alphabetically by id in navigation', () => {
    const pluginItems = buildSettingsNavigation({
      ...sources,
      plugins: [
        { pluginId: 'zeta', label: 'Zeta Plugin', isEnabled: true },
        { pluginId: 'alpha', label: 'Alpha Plugin', isEnabled: true },
        { pluginId: 'beta', label: 'Beta Plugin', isEnabled: false },
      ],
    }).at(-1)!.items
    expect(pluginItems.map((item) => item.id)).toEqual([
      'plugins',
      'plugin:alpha',
      'plugin:beta',
      'plugin:zeta',
    ])
  })

  it('marks the navigation item of a page', () => {
    expect(settingsNavigationItemId('llm')).toBe('llm')
    expect(settingsNavigationItemId('plugin:case')).toBe('plugin:case')
    expect(settingsNavigationItemId('ai-profiles:overview')).toBe('ai-profiles')
    expect(settingsNavigationItemId('ai-profile:new')).toBe('ai-profiles')
    expect(settingsNavigationItemId('ai-project:notes')).toBe('ai-profiles')
    expect(settingsNavigationItemId('nope')).toBeUndefined()
  })

  it('accepts workspace pages before the workspace is read', () => {
    const loaded = { ...sources, isWorkspaceLoaded: true }
    expect(isSettingsTabAvailable('ai-profile:writer', loaded)).toBe(true)
    expect(isSettingsTabAvailable('ai-profile:new', loaded)).toBe(true)
    expect(isSettingsTabAvailable('ai-profile:gone', loaded)).toBe(false)
    expect(isSettingsTabAvailable('ai-project:gone', loaded)).toBe(false)
    expect(
      isSettingsTabAvailable('ai-profile:gone', {
        ...loaded,
        isWorkspaceLoaded: false,
      })
    ).toBe(true)
    expect(isSettingsTabAvailable('plugin:missing', loaded)).toBe(false)
    expect(isSettingsTabAvailable('unknown', loaded)).toBe(false)
  })

  it('titles a page by its section or entity', () => {
    expect(settingsTabTitle('llm', sources)).toBe('settings.llmTab')
    expect(settingsTabTitle('stt', sources)).toBe('settings.sttTab')
    expect(settingsTabTitle('plugins', sources)).toBe('settings.pluginsTab')
    expect(settingsTabTitle('plugin:case', sources)).toBe('Text case')
    expect(settingsTabTitle('ai-profile:writer', sources)).toBe(
      'settings.profilePageTitle: Writer'
    )
    expect(settingsTabTitle('ai-project:notes', sources)).toBe(
      'settings.projectPageTitle: Notes'
    )
    expect(settingsTabTitle('ai-profile:new', sources)).toBe(
      'settings.newProfile'
    )
    expect(settingsTabTitle('ai-project:gone', sources)).toBe(
      'settings.projectsTitle'
    )
    expect(settingsTabTitle('ai-profiles', sources)).toBe(
      'settings.aiProfilesTab'
    )
  })

  it('renders a heading only for plugin and entity subpages', () => {
    expect(hasSettingsPageTitle('general')).toBe(false)
    expect(hasSettingsPageTitle('editor')).toBe(false)
    expect(hasSettingsPageTitle('global-actions')).toBe(false)
    expect(hasSettingsPageTitle('llm')).toBe(false)
    expect(hasSettingsPageTitle('plugins')).toBe(false)
    expect(hasSettingsPageTitle('ai-profiles')).toBe(false)
    expect(hasSettingsPageTitle('ai-profiles:overview')).toBe(false)
    expect(hasSettingsPageTitle('commands')).toBe(false)
    expect(hasSettingsPageTitle('nope')).toBe(false)

    expect(hasSettingsPageTitle('plugin:case')).toBe(true)
    expect(hasSettingsPageTitle('ai-profile:writer')).toBe(true)
    expect(hasSettingsPageTitle('ai-profile:new')).toBe(true)
    expect(hasSettingsPageTitle('ai-project:notes')).toBe(true)
    expect(hasSettingsPageTitle('ai-project:new')).toBe(true)
  })
})

describe('settings titles of config paths', () => {
  it('names each tab once, a field on its own tab, and an unknown section by its key', () => {
    expect(
      settingsTitlesOfConfigPaths(
        [
          'llm.models[a].name',
          'llm.tasks.chat.rule',
          'appearance.theme',
          'appearance.contrast',
          'translation.targetLanguages.q',
          'future',
        ],
        (key) => `t:${key}`
      )
    ).toEqual([
      't:settings.llmTab',
      't:settings.generalTab',
      't:settings.languagesTab',
      'future',
    ])
  })
})
