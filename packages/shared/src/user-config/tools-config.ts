import type { ChatToolAnnotations } from '@tyco/plugin-sdk'

import type { HttpSettings } from '../generated/desktop-types'
import type { SensitiveFilesConfig } from '../sensitive-files'

/**
 * Tool sources and the permissions to them, see `dev_docs/architecture.md`,
 * "Tool sources and permissions"
 */

/** Where a tool comes from */
export const TOOL_SOURCE_KINDS = ['core', 'plugin', 'mcp', 'commands'] as const
export type ToolSourceKind = (typeof TOOL_SOURCE_KINDS)[number]

/**
 * What a tool may do, as the MCP tool annotations: `readOnlyHint` (it changes
 * nothing), `destructiveHint` (a change it makes deletes or cannot be undone),
 * `openWorldHint` (a request outside the app: the network, a script, another
 * program). A hint left out takes the cautious MCP default: it writes, deletes
 * and reaches out
 */
export type ToolAnnotations = ChatToolAnnotations

/** How freely an enabled tool runs */
export type ToolPolicy = 'ask' | 'allow'

/** A stable reference to a tool source, or to one of its tools */
export interface ToolRef {
  sourceKind: ToolSourceKind
  /** `files`, `web`, a plugin id, an MCP server id, or `commands` */
  sourceId: string
  /** The whole source when absent */
  toolName?: string
  /** The approved revision of a library command or plugin tool. */
  recipientRevision?: string
}

/**
 * The tool catalog: the sources and tools switched off everywhere, for every
 * profile and AI command; "Ask AI" has its own web switch. What is not listed
 * is on
 */
export interface ToolCatalogSettings {
  /** By source key, `<kind>:<id>` */
  sources: Record<string, { isEnabled: boolean }>
  /** By tool key, `<kind>:<id>:<tool>` */
  tools?: Record<string, { isEnabled: boolean }>
  /**
   * What the file tools do with files that may hold passwords or keys; the
   * defaults when absent, see `sensitive-files.ts`
   */
  sensitiveFiles?: SensitiveFilesConfig
  /**
   * What `http_request` may reach on this device only: the access to the local
   * network and this computer, by profile reference and by command id (device)
   */
  httpLocal?: HttpLocalSettings
}

/** The device part of the `http_request` settings: the local access only */
export interface HttpLocalSettings {
  profiles?: Record<string, HttpSettings>
  commands?: Record<string, HttpSettings>
}
