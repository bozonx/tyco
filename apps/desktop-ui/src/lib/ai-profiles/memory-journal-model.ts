import { ref } from 'vue'
import type {
  ProfileMemoryChangeKind,
  ProfileMemoryJournalEntry,
  ProfileMemoryJournalFile,
} from '@tyco/shared'

/** How many of the latest memory changes a profile tab shows */
export const RECENT_MEMORY_CHANGE_COUNT = 5
/** How many of the latest memory changes the profile settings show */
export const SETTINGS_MEMORY_CHANGE_COUNT = 20
/**
 * How many changes the profile settings read: as many as the backend returns,
 * so that a filter by file still finds some
 */
export const SETTINGS_MEMORY_CHANGE_LOAD_COUNT = 50

export const MEMORY_CHANGE_ICONS: Record<ProfileMemoryChangeKind, string> = {
  add: 'mdi:plus',
  replace: 'mdi:pencil-outline',
  rewrite: 'mdi:file-document-edit-outline',
  compact: 'mdi:auto-fix',
  edit: 'mdi:square-edit-outline',
  undo: 'mdi:undo',
  delete: 'mdi:trash-can-outline',
  forget: 'mdi:eraser',
}

/** The message keys naming each kind of change */
export const MEMORY_CHANGE_LABEL_KEYS: Record<ProfileMemoryChangeKind, string> =
  {
    add: 'memoryJournal.kind.add',
    replace: 'memoryJournal.kind.replace',
    rewrite: 'memoryJournal.kind.rewrite',
    compact: 'memoryJournal.kind.compact',
    edit: 'memoryJournal.kind.edit',
    undo: 'memoryJournal.kind.undo',
    delete: 'memoryJournal.kind.delete',
    forget: 'memoryJournal.kind.forget',
  }

/** The longest line of a change shown in a list */
const MAX_SUMMARY_LENGTH = 160

const bulletText = (line: string) =>
  line
    .trim()
    .replace(/^[-*]\s+/, '')
    .replace(/^#+\s*/, '')

/**
 * One line telling what a change wrote: its first added line, or else the first
 * one it removed; counts of the lines added and removed
 */
export function summarizeMemoryChange(entry: ProfileMemoryJournalEntry): {
  text: string
  isRemoval: boolean
  addedCount: number
  removedCount: number
} {
  const added = entry.added.map(bulletText).find(Boolean)
  const removed = entry.removed.map(bulletText).find(Boolean)
  const text = added ?? removed ?? ''
  return {
    text:
      text.length > MAX_SUMMARY_LENGTH
        ? `${text.slice(0, MAX_SUMMARY_LENGTH - 1)}…`
        : text,
    isRemoval: added === undefined && removed !== undefined,
    addedCount: entry.added.length,
    removedCount: entry.removed.length,
  }
}

/** The first `limit` changes of one memory file; of all files without one */
export function filterMemoryChanges(
  changes: readonly ProfileMemoryJournalEntry[],
  file: string,
  limit = changes.length
): ProfileMemoryJournalEntry[] {
  const shown = file
    ? changes.filter((change) => change.file === file)
    : changes
  return shown.slice(0, limit)
}

const JOURNAL_FILE_NAME = /^(\d{4})-(\d{2})_(.+)\.log$/

/**
 * What a journal file holds, from its name `<YYYY-MM>_<device>.log`: the month
 * and the device, e.g. "November 2026 · laptop"
 */
export function journalFileLabel(file: string, locale: string): string {
  const match = JOURNAL_FILE_NAME.exec(file)
  if (!match) return file
  const [, year, month, device] = match
  const date = new Date(Number(year), Number(month) - 1, 1)
  const monthLabel = new Intl.DateTimeFormat(locale, {
    month: 'long',
    year: 'numeric',
  }).format(date)
  return `${monthLabel} · ${device}`
}

/** The time of a change: the time alone today, the date too before */
export function formatMemoryChangeTime(
  timestampMs: number,
  locale: string,
  now = new Date()
): string {
  const date = new Date(timestampMs)
  const isToday = date.toDateString() === now.toDateString()
  return new Intl.DateTimeFormat(
    locale,
    isToday
      ? { timeStyle: 'short' }
      : { dateStyle: 'short', timeStyle: 'short' }
  ).format(date)
}

export interface MemoryJournalDependencies {
  listFiles: (profileId: string) => Promise<ProfileMemoryJournalFile[]>
  listChanges: (
    profileId: string,
    limit: number
  ) => Promise<ProfileMemoryJournalEntry[]>
  open: (profileId: string, file: string) => Promise<unknown>
  clear: (profileId: string) => Promise<unknown>
  reportError: (error: unknown) => void
}

/**
 * The change journal of a profile's memory: its files, for the settings, and
 * its latest changes, for the profile tab and the settings. A load for an
 * earlier profile never overwrites a later one.
 */
export function createMemoryJournalModel(deps: MemoryJournalDependencies) {
  const files = ref<ProfileMemoryJournalFile[]>([])
  const changes = ref<ProfileMemoryJournalEntry[]>([])
  /** Whether the latest changes are being read */
  const isLoading = ref(false)
  const isClearing = ref(false)
  // the files and the changes load apart: a load of one never drops the other
  const revisions = { files: 0, changes: 0 }
  let isDisposed = false

  function reset() {
    revisions.files += 1
    revisions.changes += 1
    files.value = []
    changes.value = []
    isLoading.value = false
  }

  async function load<T>(
    kind: keyof typeof revisions,
    request: () => Promise<T>,
    apply: (value: T) => void
  ) {
    if (isDisposed) return
    const current = ++revisions[kind]
    const isCurrent = () => !isDisposed && current === revisions[kind]
    if (kind === 'changes') isLoading.value = true
    try {
      const value = await request()
      if (isCurrent()) apply(value)
    } catch (error) {
      if (isCurrent()) deps.reportError(error)
    } finally {
      if (kind === 'changes' && current === revisions[kind])
        isLoading.value = false
    }
  }

  const loadFiles = (profileId: string) =>
    load(
      'files',
      () => deps.listFiles(profileId),
      (value) => (files.value = value)
    )

  const loadChanges = (profileId: string, limit = RECENT_MEMORY_CHANGE_COUNT) =>
    load(
      'changes',
      () => deps.listChanges(profileId, limit),
      (value) => (changes.value = value)
    )

  async function open(profileId: string, file: string) {
    if (isDisposed) return
    try {
      await deps.open(profileId, file)
    } catch (error) {
      if (!isDisposed) deps.reportError(error)
    }
  }

  /** Deletes the journal, then lists its files again */
  async function clear(profileId: string) {
    if (isDisposed || isClearing.value) return
    isClearing.value = true
    try {
      await deps.clear(profileId)
      if (!isDisposed) {
        changes.value = []
        await loadFiles(profileId)
      }
    } catch (error) {
      if (!isDisposed) deps.reportError(error)
    } finally {
      isClearing.value = false
    }
  }

  function dispose() {
    isDisposed = true
    reset()
  }

  return {
    files,
    changes,
    isLoading,
    isClearing,
    reset,
    loadFiles,
    loadChanges,
    open,
    clear,
    dispose,
  }
}
