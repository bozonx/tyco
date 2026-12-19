import type {
  EditorHistoryItem,
  EditorHistoryOperation,
  EditorHistoryOrigin,
} from '@tyco/shared'

/**
 * What the history list shows. The filters are made for finding an entry, not
 * for classifying it: one entry may match several, e.g. a styling run by a
 * voice command is both text processing and a command. `all` also has the
 * entries no other filter shows, such as quick request answers.
 */
export type HistoryFilter =
  'all' | 'input' | 'textProcessing' | 'commands' | 'plugins' | 'problems'

export const HISTORY_FILTERS: readonly HistoryFilter[] = [
  'all',
  'input',
  'textProcessing',
  'commands',
  'plugins',
  'problems',
]

export const DEFAULT_HISTORY_FILTER: HistoryFilter = 'all'

type FilteredItem = Pick<
  EditorHistoryItem,
  | 'kind'
  | 'isResultApplied'
  | 'origin'
  | 'operation'
  | 'instruction'
  | 'failure'
>

/** Text the user typed, dictated or had the computer sound transcribed */
const INPUT_ORIGINS: ReadonlySet<EditorHistoryOrigin> = new Set([
  'editor',
  'quickInput',
  'voice',
  'listen',
])

const COMMAND_RUN_ORIGINS: ReadonlySet<EditorHistoryOrigin> = new Set([
  'commandRun',
  'externalRun',
  'quietRun',
])

/** AI operations that rewrite the user's text */
const TEXT_PROCESSING_OPERATIONS: ReadonlySet<EditorHistoryOperation> = new Set(
  ['correction', 'styling', 'transformation', 'translation']
)

/** Whether the entry was created by the voice commands overlay */
export function isVoiceCommandHistoryItem(
  item: Pick<EditorHistoryItem, 'instruction'>
): boolean {
  return item.instruction?.inputKind === 'voice'
}

function isCommandRun(item: Pick<EditorHistoryItem, 'origin'>): boolean {
  return !!item.origin && COMMAND_RUN_ORIGINS.has(item.origin)
}

/** Typed, dictated or transcribed; not a voice command */
export function isInputHistoryItem(item: FilteredItem): boolean {
  return (
    !!item.origin &&
    INPUT_ORIGINS.has(item.origin) &&
    !isVoiceCommandHistoryItem(item)
  )
}

export function isTextProcessingHistoryItem(item: FilteredItem): boolean {
  return !!item.operation && TEXT_PROCESSING_OPERATIONS.has(item.operation)
}

/** An AI command, a voice command, or a command run in or outside TyCo */
export function isCommandHistoryItem(item: FilteredItem): boolean {
  return (
    item.operation === 'aiTask' ||
    isVoiceCommandHistoryItem(item) ||
    isCommandRun(item)
  )
}

/**
 * A text that may be what the user lost: a draft, or the source of an AI
 * operation that failed, was cancelled, or whose result was not inserted or
 * copied
 */
export function isProblemHistoryItem(
  item: Pick<
    EditorHistoryItem,
    'kind' | 'isResultApplied' | 'origin' | 'failure'
  >
): boolean {
  if (isCommandRun(item)) return Boolean(item.failure)
  if (item.kind === 'draft') return item.origin !== 'editor'
  if (item.kind === 'source') {
    return Boolean(item.failure) || !item.isResultApplied
  }
  return false
}

const MATCHERS: Record<
  Exclude<HistoryFilter, 'all'>,
  (item: FilteredItem) => boolean
> = {
  input: isInputHistoryItem,
  textProcessing: isTextProcessingHistoryItem,
  commands: isCommandHistoryItem,
  plugins: (item) => item.origin === 'plugin',
  problems: isProblemHistoryItem,
}

/**
 * The categories represented in the complete history, before search or
 * filtering.
 */
export function availableHistoryFilters(
  items: readonly FilteredItem[]
): HistoryFilter[] {
  return HISTORY_FILTERS.filter(
    (filter) => filter === 'all' || items.some(MATCHERS[filter])
  )
}

export function filterEditorHistory<T extends FilteredItem>(
  items: readonly T[],
  filter: HistoryFilter
): T[] {
  if (filter === 'all') return [...items]
  return items.filter(MATCHERS[filter])
}

/**
 * The filter the history opens with for entries from `origin`, e.g. after a
 * quiet run.
 */
export function historyFilterOfOrigin(
  origin: EditorHistoryOrigin | null | undefined
): HistoryFilter {
  if (!origin) return DEFAULT_HISTORY_FILTER
  if (INPUT_ORIGINS.has(origin)) return 'input'
  if (COMMAND_RUN_ORIGINS.has(origin)) return 'commands'
  if (origin === 'plugin') return 'plugins'
  return DEFAULT_HISTORY_FILTER
}

/** Every profile, the entries made without one, or one profile by its id */
export type HistoryProfileFilter = 'all' | 'none' | (string & {})

export const ALL_HISTORY_PROFILES: HistoryProfileFilter = 'all'
export const NO_HISTORY_PROFILE: HistoryProfileFilter = 'none'

export function filterHistoryByProfile<
  T extends Pick<EditorHistoryItem, 'profileId'>,
>(items: readonly T[], profile: HistoryProfileFilter): T[] {
  if (profile === ALL_HISTORY_PROFILES) return [...items]
  if (profile === NO_HISTORY_PROFILE)
    return items.filter((item) => !item.profileId)
  return items.filter((item) => item.profileId === profile)
}
