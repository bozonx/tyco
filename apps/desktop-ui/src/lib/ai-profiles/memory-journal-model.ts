import { ref } from 'vue'
import type {
  ProfileMemoryChangeKind,
  ProfileMemoryJournalEntry,
  ProfileMemoryJournalFile,
} from '@tyco/shared'

/** How many of the latest memory changes a profile chat shows */
export const RECENT_MEMORY_CHANGE_COUNT = 5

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
 * its latest changes, for the chat. A load for an earlier profile never
 * overwrites a later one.
 */
export function createMemoryJournalModel(deps: MemoryJournalDependencies) {
  const files = ref<ProfileMemoryJournalFile[]>([])
  const changes = ref<ProfileMemoryJournalEntry[]>([])
  const isLoading = ref(false)
  const isClearing = ref(false)
  let revision = 0
  let isDisposed = false

  function reset() {
    revision += 1
    files.value = []
    changes.value = []
    isLoading.value = false
  }

  async function load<T>(request: () => Promise<T>, apply: (value: T) => void) {
    if (isDisposed) return
    const current = ++revision
    isLoading.value = true
    try {
      const value = await request()
      if (!isDisposed && current === revision) apply(value)
    } catch (error) {
      if (!isDisposed && current === revision) deps.reportError(error)
    } finally {
      if (current === revision) isLoading.value = false
    }
  }

  const loadFiles = (profileId: string) =>
    load(
      () => deps.listFiles(profileId),
      (value) => (files.value = value)
    )

  const loadChanges = (profileId: string, limit = RECENT_MEMORY_CHANGE_COUNT) =>
    load(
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

  /** Opens the journal file of the latest change */
  async function openLatest(profileId: string) {
    const file = changes.value[0]?.journalFile ?? files.value[0]?.file
    if (file) await open(profileId, file)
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
    openLatest,
    clear,
    dispose,
  }
}
