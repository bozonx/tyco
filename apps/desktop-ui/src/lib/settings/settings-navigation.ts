import type { NavigationItem } from '../ui/navigation-item'

/**
 * Settings pages without a parameter, grouped and in navigation order. The
 * actions come first, as the settings changed most; the general group sits
 * under the settings title. A `title` group heads the groups after it
 */
export const SETTINGS_NAVIGATION_GROUPS = [
  {
    id: 'actions',
    labelKey: 'settings.actionsCategory',
    isTitle: true,
    sections: [
      {
        id: 'main-actions',
        labelKey: 'settings.actionsTab',
        navigationLabelKey: 'settings.actionWindowNavTab',
        icon: 'mdi:gesture-tap-button',
      },
      {
        id: 'transformations',
        labelKey: 'settings.transformationsTab',
        navigationLabelKey: 'settings.transformationsNavTab',
        icon: 'mdi:auto-fix',
      },
      {
        id: 'styling',
        labelKey: 'settings.stylingTab',
        navigationLabelKey: 'settings.stylingNavTab',
        icon: 'mdi:palette-outline',
      },
      {
        id: 'chat-prompts',
        labelKey: 'settings.chatPromptsTab',
        icon: 'mdi:lightning-bolt-outline',
      },
      {
        id: 'languages',
        labelKey: 'settings.languagesTab',
        icon: 'mdi:translate-variant',
      },
      {
        id: 'favorites',
        labelKey: 'settings.favoritesTab',
        navigationLabelKey: 'settings.favoritesNavTab',
        icon: 'mdi:card-text-outline',
      },
    ],
  },
  {
    id: 'ai',
    labelKey: 'settings.aiCategory',
    sections: [
      {
        id: 'ai-profiles',
        labelKey: 'settings.aiProfilesTab',
        icon: 'mdi:account-group-outline',
      },
      { id: 'llm', labelKey: 'settings.llmTab', icon: 'mdi:cube-outline' },
      {
        id: 'stt',
        labelKey: 'settings.sttTab',
        navigationLabelKey: 'settings.sttNavTab',
        icon: 'mdi:microphone-outline',
      },
      { id: 'chat', labelKey: 'settings.chat', icon: 'mdi:chat-outline' },
      {
        id: 'translations',
        labelKey: 'settings.translationsTab',
        icon: 'mdi:translate',
      },
      {
        id: 'dialog',
        labelKey: 'settings.dialogTab',
        icon: 'mdi:account-voice',
      },
      {
        id: 'correction',
        labelKey: 'settings.correctionTab',
        icon: 'mdi:spellcheck',
      },
    ],
  },
  {
    id: 'automation',
    labelKey: 'settings.automationCategory',
    sections: [
      {
        id: 'commands',
        labelKey: 'settings.commandsTab',
        icon: 'mdi:console-line',
      },
      {
        id: 'variables',
        labelKey: 'settings.variablesTab',
        icon: 'mdi:variable',
      },
      { id: 'tools', labelKey: 'settings.toolsTab', icon: 'mdi:tools' },
    ],
  },
  {
    id: 'general',
    labelKey: 'nav.settings',
    isTitle: true,
    sections: [
      {
        id: 'account',
        labelKey: 'settings.accountTab',
        icon: 'mdi:account-circle-outline',
      },
      {
        id: 'general',
        labelKey: 'settings.generalTab',
        icon: 'mdi:tune-variant',
      },
      {
        id: 'global-actions',
        labelKey: 'settings.hotkeysTab',
        icon: 'mdi:keyboard-outline',
      },
      {
        id: 'editor',
        labelKey: 'settings.editorTab',
        icon: 'mdi:pencil-outline',
      },
      { id: 'history', labelKey: 'settings.historyTab', icon: 'mdi:history' },
    ],
  },
  {
    id: 'plugins',
    labelKey: 'settings.pluginsTab',
    sections: [
      {
        id: 'plugins',
        labelKey: 'settings.pluginsTab',
        navigationLabelKey: 'settings.allPluginsTab',
        icon: 'mdi:view-grid-outline',
      },
    ],
  },
] as const

type SettingsSection =
  (typeof SETTINGS_NAVIGATION_GROUPS)[number]['sections'][number]

export type SettingsSectionId = SettingsSection['id']

/** A section shown by its own tab; the AI profiles section opens the overview */
export type SettingsPageSectionId = Exclude<SettingsSectionId, 'ai-profiles'>

export const DEFAULT_SETTINGS_TAB: SettingsPageSectionId = 'main-actions'
export const AI_OVERVIEW_TAB = 'ai-profiles:overview'
/** The id part of a profile or project tab that creates a new one */
export const NEW_ENTITY_ID = 'new'

/** Sections shown only in development mode */
const DEVELOPMENT_SECTION_IDS: readonly string[] = [
  'ai-profiles',
  'dialog',
  'commands',
  'variables',
  'tools',
  'correction',
  'editor',
]

const SECTIONS = SETTINGS_NAVIGATION_GROUPS.flatMap(
  (group): readonly SettingsSection[] => group.sections
)
const SECTION_IDS = new Set<string>(SECTIONS.map((section) => section.id))

/** What a settings tab id names; detail pages carry their entity id */
export type SettingsTab =
  | { kind: 'section'; id: SettingsPageSectionId }
  | { kind: 'ai-overview' }
  | { kind: 'plugin'; pluginId: string }
  | { kind: 'ai-profile'; profileId: string }
  | { kind: 'ai-project'; projectId: string }
  | { kind: 'unknown' }

const PREFIXES = {
  'plugin:': 'plugin',
  'ai-profile:': 'ai-profile',
  'ai-project:': 'ai-project',
} as const

export function parseSettingsTab(tab: string): SettingsTab {
  // the bare AI profiles section opens the overview
  if (tab === 'ai-profiles' || tab === AI_OVERVIEW_TAB)
    return { kind: 'ai-overview' }
  if (SECTION_IDS.has(tab))
    return { kind: 'section', id: tab as SettingsPageSectionId }
  for (const [prefix, kind] of Object.entries(PREFIXES)) {
    if (!tab.startsWith(prefix)) continue
    const id = tab.slice(prefix.length)
    if (!id) break
    if (kind === 'plugin') return { kind, pluginId: id }
    if (kind === 'ai-profile') return { kind, profileId: id }
    return { kind: 'ai-project', projectId: id }
  }
  return { kind: 'unknown' }
}

export const pluginTab = (pluginId: string) => `plugin:${pluginId}`
export const profileTab = (profileId: string) => `ai-profile:${profileId}`
export const projectTab = (projectId: string) => `ai-project:${projectId}`

export interface SettingsNavigationSources {
  isInDevelopment?: boolean
  translate: (key: string, params?: { name: string }) => string
  profiles: readonly { id: string; name: string; icon?: string }[]
  projects: readonly { id: string; name: string; isExternal: boolean }[]
  plugins: readonly { pluginId: string; label: string; isEnabled: boolean }[]
}

/**
 * The navigation item a tab marks: a plugin page has its own item, a profile or
 * project page marks the AI profiles section
 */
export function settingsNavigationItemId(tab: string): string | undefined {
  const parsed = parseSettingsTab(tab)
  switch (parsed.kind) {
    case 'section':
      return parsed.id
    case 'ai-overview':
    case 'ai-profile':
    case 'ai-project':
      return 'ai-profiles'
    case 'plugin':
      return pluginTab(parsed.pluginId)
    default:
      return undefined
  }
}

export interface SettingsNavigationGroup {
  id: string
  label?: string
  /** The heading is a title of the navigation, not a category under one */
  isTitle: boolean
  items: NavigationItem[]
}

/**
 * The navigation groups. Each plugin follows the page listing all plugins;
 * profiles and projects are listed only on their own page
 */
export function buildSettingsNavigation(
  sources: Pick<
    SettingsNavigationSources,
    'translate' | 'plugins' | 'isInDevelopment'
  >
): SettingsNavigationGroup[] {
  const { translate } = sources
  return SETTINGS_NAVIGATION_GROUPS.flatMap((group) => {
    const items: NavigationItem[] = group.sections
      .filter(
        (section) =>
          !DEVELOPMENT_SECTION_IDS.includes(section.id) ||
          sources.isInDevelopment
      )
      .map((section) => ({
        id: section.id,
        name: translate(navigationLabelKey(section)),
        icon: section.icon,
      }))
    if (group.id === 'plugins') {
      const sortedPlugins = [...sources.plugins].sort((a, b) =>
        a.pluginId.localeCompare(b.pluginId)
      )
      items.push(...sortedPlugins.map(pluginNavigationItem(translate)))
    }
    if (!items.length) return []
    return [
      {
        id: group.id,
        label: 'labelKey' in group ? translate(group.labelKey) : undefined,
        isTitle: 'isTitle' in group && group.isTitle,
        items,
      },
    ]
  })
}

/** A section may name itself in the navigation unlike its page heading */
const navigationLabelKey = (section: {
  labelKey: string
  navigationLabelKey?: string
}) => section.navigationLabelKey ?? section.labelKey

/** Only a disabled plugin carries a status, as the exception to note */
const pluginNavigationItem =
  (translate: (key: string) => string) =>
  (plugin: SettingsNavigationSources['plugins'][number]): NavigationItem => ({
    id: pluginTab(plugin.pluginId),
    name: plugin.label,
    icon: 'mdi:puzzle-outline',
    ...(plugin.isEnabled
      ? {}
      : { status: translate('settings.pluginStatusOff'), isEnabled: false }),
  })

/**
 * Whether a tab can be shown. A profile or project tab is accepted while the
 * workspace is still being read, since its entity may not be known yet
 */
export function isSettingsTabAvailable(
  tab: string,
  sources: Omit<SettingsNavigationSources, 'translate'> & {
    isWorkspaceLoaded: boolean
  }
): boolean {
  const parsed = parseSettingsTab(tab)
  if (
    ['ai-overview', 'ai-profile', 'ai-project'].includes(parsed.kind) &&
    !sources.isInDevelopment
  )
    return false
  switch (parsed.kind) {
    case 'section':
      return (
        !DEVELOPMENT_SECTION_IDS.includes(parsed.id) ||
        Boolean(sources.isInDevelopment)
      )
    case 'ai-overview':
      return true
    case 'plugin':
      return sources.plugins.some(
        (plugin) => plugin.pluginId === parsed.pluginId
      )
    case 'ai-profile':
      return (
        !sources.isWorkspaceLoaded ||
        parsed.profileId === NEW_ENTITY_ID ||
        sources.profiles.some((profile) => profile.id === parsed.profileId)
      )
    case 'ai-project':
      return (
        !sources.isWorkspaceLoaded ||
        parsed.projectId === NEW_ENTITY_ID ||
        sources.projects.some((project) => project.id === parsed.projectId)
      )
    default:
      return false
  }
}

/**
 * Whether a settings tab renders a page title heading. Top-level sections and
 * overviews rely on their section headings and navigation item; plugin pages
 * and entity detail subpages show their title.
 */
export function hasSettingsPageTitle(tab: string): boolean {
  const parsed = parseSettingsTab(tab)
  return (
    parsed.kind === 'plugin' ||
    parsed.kind === 'ai-profile' ||
    parsed.kind === 'ai-project'
  )
}

/** The page heading of a tab */
export function settingsTabTitle(
  tab: string,
  sources: SettingsNavigationSources
): string {
  const { translate } = sources
  const parsed = parseSettingsTab(tab)
  switch (parsed.kind) {
    case 'section':
      return translate(
        SECTIONS.find((section) => section.id === parsed.id)!.labelKey
      )
    case 'ai-overview':
      return translate('settings.aiProfilesTab')
    case 'plugin':
      return (
        sources.plugins.find((plugin) => plugin.pluginId === parsed.pluginId)
          ?.label ?? ''
      )
    case 'ai-profile': {
      if (parsed.profileId === NEW_ENTITY_ID)
        return translate('settings.newProfile')
      const name = sources.profiles.find(
        (profile) => profile.id === parsed.profileId
      )?.name
      return name
        ? translate('settings.profilePageTitle', { name })
        : translate('settings.aiProfilesTab')
    }
    case 'ai-project': {
      if (parsed.projectId === NEW_ENTITY_ID)
        return translate('settings.newProject')
      const name = sources.projects.find(
        (project) => project.id === parsed.projectId
      )?.name
      return name
        ? translate('settings.projectPageTitle', { name })
        : translate('settings.projectsTitle')
    }
    default:
      return ''
  }
}

/** The settings tab that edits a section of the config, by its key */
const CONFIG_SECTION_TABS: Record<string, SettingsSectionId> = {
  appearance: 'general',
  language: 'general',
  windowInsertion: 'general',
  mainWindow: 'general',
  isInDevelopment: 'general',
  editor: 'editor',
  markdown: 'editor',
  quickWindow: 'correction',
  hotkeys: 'global-actions',
  externalAccess: 'general',
  variables: 'variables',
  commands: 'commands',
  translation: 'translations',
  actionPages: 'main-actions',
  customActionSlots: 'global-actions',
  llm: 'llm',
  transformations: 'transformations',
  styling: 'styling',
  chatPrompts: 'chat-prompts',
  favorites: 'favorites',
  aiVaults: 'ai-profiles',
  aiProfiles: 'ai-profiles',
  plugins: 'plugins',
  tools: 'tools',
  chat: 'chat',
  stt: 'stt',
  dialog: 'dialog',
}

/** Fields of a section edited on another tab than the rest of it */
const CONFIG_FIELD_TABS: Record<string, SettingsSectionId> = {
  'translation.targetLanguages': 'languages',
  'editor.history': 'history',
  'chat.history': 'history',
}

/**
 * The titles of the settings tabs that edit the given config paths, e.g.
 * `llm.models[x].name`, each once; a path of no tab shows its section key
 */
export function settingsTitlesOfConfigPaths(
  paths: readonly string[],
  translate: (key: string) => string
): string[] {
  const titles = paths.map((path) => {
    const [section = path, field] = path.split(/[.[]/)
    const id =
      CONFIG_FIELD_TABS[`${section}.${field}`] ?? CONFIG_SECTION_TABS[section]
    const tab = id && SECTIONS.find((item) => item.id === id)
    return tab ? translate(tab.labelKey) : section
  })
  return [...new Set(titles)]
}
