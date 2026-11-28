import defaults from './sensitive-files.json' with { type: 'json' }

/**
 * Files that may hold passwords or keys: what the file tools do with them, and
 * by which names they are told. Rust applies the same rules
 * (`services/ai_tools/sensitive_files.rs`); the cases of
 * `fixtures/sensitive-files.json` keep the two alike
 */

/** `ask` asks the user before every call; `deny` keeps the tools out */
export type SensitiveFileAccess = 'ask' | 'allow' | 'deny'

export const SENSITIVE_FILE_ACCESS_MODES: readonly SensitiveFileAccess[] = [
  'ask',
  'allow',
  'deny',
]

export const DEFAULT_SENSITIVE_FILE_ACCESS: SensitiveFileAccess = 'ask'

/**
 * Name patterns: `*` stands for any run of characters, `?` for one, case is
 * ignored; `!` before a pattern makes an exception
 */
export const DEFAULT_SENSITIVE_FILE_PATTERNS: readonly string[] =
  defaults.defaultPatterns

/** `tools.sensitiveFiles` of the user config; the defaults where unset */
export interface SensitiveFilesConfig {
  access?: SensitiveFileAccess
  patterns?: string[]
}

/** The rules a config gives, with the defaults for what it leaves out */
export interface SensitiveFileRules {
  access: SensitiveFileAccess
  patterns: readonly string[]
}

export function sensitiveFileRules(
  config: SensitiveFilesConfig | undefined
): SensitiveFileRules {
  return {
    access: config?.access ?? DEFAULT_SENSITIVE_FILE_ACCESS,
    patterns: config?.patterns ?? DEFAULT_SENSITIVE_FILE_PATTERNS,
  }
}

/**
 * A pattern as it is matched: trimmed, without slashes around it; empty for one
 * that cannot match a name, e.g. with a slash inside
 */
export function normalizeSensitiveFilePattern(pattern: string): string {
  const trimmed = pattern.trim()
  const isException = trimmed.startsWith('!')
  const body = (isException ? trimmed.slice(1) : trimmed)
    .trim()
    .replace(/^[\\/]+|[\\/]+$/g, '')
  if (!body || /[\\/]/.test(body)) return ''
  return isException ? `!${body}` : body
}

/** The patterns of a text, one per line, without empty and repeated ones */
export function sensitiveFilePatternsOf(text: string): string[] {
  const patterns: string[] = []
  for (const line of text.split(/\r?\n/)) {
    const pattern = normalizeSensitiveFilePattern(line)
    if (pattern && !patterns.includes(pattern)) patterns.push(pattern)
  }
  return patterns
}

const fold = (text: string) => Array.from(text.toLowerCase())

/** Whether a name matches a glob of `*` and `?`, ignoring case */
export function matchesNameGlob(glob: string, name: string): boolean {
  const pattern = fold(glob)
  const text = fold(name)
  let p = 0
  let t = 0
  let star = -1
  let resume = 0
  while (t < text.length) {
    if (p < pattern.length && pattern[p] === '*') {
      star = p
      p += 1
      resume = t
    } else if (
      p < pattern.length &&
      (pattern[p] === '?' || pattern[p] === text[t])
    ) {
      p += 1
      t += 1
    } else if (star >= 0) {
      p = star + 1
      resume += 1
      t = resume
    } else return false
  }
  while (p < pattern.length && pattern[p] === '*') p += 1
  return p === pattern.length
}

/** Whether a file or folder name is one the patterns name */
export function isSensitiveFileName(
  patterns: readonly string[],
  name: string
): boolean {
  let isSensitive = false
  for (const raw of patterns) {
    const pattern = normalizeSensitiveFilePattern(raw)
    if (!pattern) continue
    if (pattern.startsWith('!')) {
      if (matchesNameGlob(pattern.slice(1), name)) return false
    } else if (!isSensitive && matchesNameGlob(pattern, name))
      isSensitive = true
  }
  return isSensitive
}

/**
 * Whether a path is a sensitive file or lies in a sensitive folder: one of its
 * names matches. `skip` leading names are not looked at, e.g. the root of a
 * model's path
 */
export function isSensitivePath(
  patterns: readonly string[],
  path: string,
  skip = 0
): boolean {
  return path
    .split(/[\\/]/)
    .filter((part) => part && part !== '.')
    .slice(skip)
    .some((name) => isSensitiveFileName(patterns, name))
}
