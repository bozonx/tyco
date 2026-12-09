import type { ToolAnnotations, ToolPolicy } from '@tyco/shared'

import { FILE_TOOL_CATALOG } from './file-tools'
import { CREATE_PROJECT_TOOL } from './project-tools'
import { SYSTEM_TOOL_CATALOG } from './system-tools'
import {
  FILES_SOURCE,
  HTTP_REQUEST_TOOL,
  PROJECTS_SOURCE,
  HTTP_SOURCE,
  SYSTEM_SOURCE,
  WEB_READ_TOOL,
  WEB_SOURCE,
  isDestructiveTool,
  isOpenWorldTool,
  isReadOnlyTool,
  type CatalogTool,
  type ToolSourceRef,
} from './tool-catalog'

/** A tool as the settings list it */
export interface CatalogToolEntry extends CatalogTool {
  labelKey?: string
  label?: string
}

/** A source as the settings list it */
export interface CatalogSourceEntry {
  source: ToolSourceRef
  labelKey?: string
  label?: string
  /** What the source is for */
  descriptionKey?: string
  description?: string
  /** What is important to know about it, shown with its description */
  notesKey?: string
  icon: string
  tools: readonly CatalogToolEntry[]
  /** The permissions of a plugin, shown with its tools */
  capabilities?: readonly string[]
  /** A plugin that does not come with Tyco */
  isThirdParty?: boolean
}

/** The built-in sources a profile switches on and off */
export const CORE_CATALOG: readonly CatalogSourceEntry[] = [
  {
    source: FILES_SOURCE,
    labelKey: 'chatTools.files.group',
    descriptionKey: 'chatTools.files.groupHint',
    notesKey: 'chatTools.files.groupNotes',
    icon: 'mdi:folder-outline',
    tools: FILE_TOOL_CATALOG.map((tool) => ({ ...tool, source: FILES_SOURCE })),
  },
  {
    source: PROJECTS_SOURCE,
    labelKey: 'settings.projectsTitle',
    icon: 'mdi:folder-plus-outline',
    tools: [CREATE_PROJECT_TOOL],
  },
  {
    source: WEB_SOURCE,
    labelKey: 'chatTools.web.group',
    descriptionKey: 'chatTools.web.groupHint',
    notesKey: 'chatTools.web.groupNotes',
    icon: 'mdi:search-web',
    tools: [
      {
        source: WEB_SOURCE,
        name: 'web_search',
        labelKey: 'chatTools.web.searchLabel',
        annotations: WEB_READ_TOOL,
      },
      {
        source: WEB_SOURCE,
        name: 'web_fetch',
        labelKey: 'chatTools.web.fetchLabel',
        annotations: WEB_READ_TOOL,
      },
    ],
  },
  {
    source: HTTP_SOURCE,
    labelKey: 'chatTools.http.group',
    descriptionKey: 'chatTools.http.groupHint',
    notesKey: 'chatTools.http.groupNotes',
    icon: 'mdi:api',
    tools: [
      {
        source: HTTP_SOURCE,
        name: 'http_request',
        labelKey: 'chatTools.http.requestLabel',
        annotations: HTTP_REQUEST_TOOL,
        // the profile only switches it: the network access decides each call
        defaultPolicy: 'allow',
      },
    ],
  },
  {
    source: SYSTEM_SOURCE,
    labelKey: 'chatTools.system.group',
    descriptionKey: 'chatTools.system.groupHint',
    icon: 'mdi:monitor-dashboard',
    tools: SYSTEM_TOOL_CATALOG,
  },
]

type Translate = (key: string, params?: Record<string, unknown>) => string

/**
 * The hint of a source wherever its tools are set: what it is for, what is
 * important to know about it and the permissions of a plugin. Undefined when
 * there is nothing to tell
 */
export function toolSourceInfo(
  entry: CatalogSourceEntry,
  t: Translate
): string | undefined {
  const description =
    entry.description ?? (entry.descriptionKey ? t(entry.descriptionKey) : '')
  const notes = entry.notesKey ? t(entry.notesKey) : ''
  const capabilities = entry.capabilities?.length
    ? t('toolPermissions.pluginCapabilities', {
        capabilities: entry.capabilities.join(', '),
      })
    : ''
  const info = [description, notes, capabilities].filter(Boolean).join('\n\n')
  return info || undefined
}

/** A badge that tells what a tool may do */
export interface ToolHintBadge {
  labelKey: string
  /** The user is warned before giving such a tool freely */
  isWarning: boolean
}

/**
 * The badges of a tool's annotations: what it does to the data, and whether it
 * reaches outside the app
 */
export function toolHintBadges(annotations: ToolAnnotations): ToolHintBadge[] {
  const badges: ToolHintBadge[] = [
    isReadOnlyTool(annotations)
      ? { labelKey: 'toolPermissions.hintReadOnly', isWarning: false }
      : isDestructiveTool(annotations)
        ? { labelKey: 'toolPermissions.hintDestructive', isWarning: true }
        : { labelKey: 'toolPermissions.hintWrite', isWarning: false },
  ]
  if (isOpenWorldTool(annotations))
    badges.push({ labelKey: 'toolPermissions.hintOpenWorld', isWarning: true })
  return badges
}

/** The i18n key of a policy's name */
export const TOOL_POLICY_LABEL_KEYS: Record<ToolPolicy, string> = {
  ask: 'settings.accessAsk',
  allow: 'settings.accessAllow',
}
