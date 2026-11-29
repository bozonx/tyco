import type { ToolPolicy, ToolRisk } from '@tyco/shared'

import { FILE_TOOL_CATALOG } from './file-tools'
import { SYSTEM_TOOL_CATALOG } from './system-tools'
import {
  FILES_SOURCE,
  HTTP_SOURCE,
  SYSTEM_SOURCE,
  WEB_SOURCE,
  type CatalogTool,
  type ToolSourceRef,
} from './tool-catalog'

/** A tool as the settings list it */
export interface CatalogToolEntry extends CatalogTool {
  labelKey?: string
  label?: string
  /** The profile only switches the tool; its rules decide the calls */
  isPolicyByCall?: boolean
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
        risk: 'external',
        defaultPolicy: 'allow',
      },
      {
        source: WEB_SOURCE,
        name: 'web_fetch',
        labelKey: 'chatTools.web.fetchLabel',
        risk: 'external',
        defaultPolicy: 'allow',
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
        risk: 'external',
        // asks by default; the network access and the rules decide each call
        defaultPolicy: 'ask',
        isPolicyByCall: true,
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

/** The i18n key of a risk's name */
export const TOOL_RISK_LABEL_KEYS: Record<ToolRisk, string> = {
  read: 'toolPermissions.riskRead',
  write: 'toolPermissions.riskWrite',
  destructive: 'toolPermissions.riskDestructive',
  external: 'toolPermissions.riskExternal',
}

/** The i18n key of a policy's name */
export const TOOL_POLICY_LABEL_KEYS: Record<ToolPolicy, string> = {
  ask: 'settings.accessAsk',
  allow: 'settings.accessAllow',
}
