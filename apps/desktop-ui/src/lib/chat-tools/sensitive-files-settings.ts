import {
  DEFAULT_SENSITIVE_FILE_ACCESS,
  DEFAULT_SENSITIVE_FILE_PATTERNS,
  sensitiveFileRules,
  type SensitiveFileAccess,
  type SensitiveFilesConfig,
  type ToolCatalogSettings,
} from '@tyco/shared'

/**
 * The setting of files that may hold secrets in the tool catalog. A default is
 * stored as no field, so that it follows the defaults of later versions
 */

const isDefaultPatterns = (patterns: readonly string[]) =>
  patterns.length === DEFAULT_SENSITIVE_FILE_PATTERNS.length &&
  patterns.every(
    (pattern, index) => pattern === DEFAULT_SENSITIVE_FILE_PATTERNS[index]
  )

function withSensitiveFiles(
  catalog: ToolCatalogSettings,
  config: SensitiveFilesConfig
): ToolCatalogSettings {
  const { sensitiveFiles: _previous, ...rest } = catalog
  return Object.keys(config).length ? { ...rest, sensitiveFiles: config } : rest
}

/** The catalog with what the tools do with files that may hold secrets */
export function withSensitiveFileAccess(
  catalog: ToolCatalogSettings,
  access: SensitiveFileAccess
): ToolCatalogSettings {
  const { access: _previous, ...rest } = catalog.sensitiveFiles ?? {}
  return withSensitiveFiles(
    catalog,
    access === DEFAULT_SENSITIVE_FILE_ACCESS ? rest : { ...rest, access }
  )
}

/** The catalog with the names of files that may hold secrets */
export function withSensitiveFilePatterns(
  catalog: ToolCatalogSettings,
  patterns: readonly string[]
): ToolCatalogSettings {
  const { patterns: _previous, ...rest } = catalog.sensitiveFiles ?? {}
  return withSensitiveFiles(
    catalog,
    isDefaultPatterns(patterns) ? rest : { ...rest, patterns: [...patterns] }
  )
}

/** Whether the names are the defaults */
export const hasDefaultSensitiveFilePatterns = (catalog: ToolCatalogSettings) =>
  isDefaultPatterns(sensitiveFileRules(catalog.sensitiveFiles).patterns)
