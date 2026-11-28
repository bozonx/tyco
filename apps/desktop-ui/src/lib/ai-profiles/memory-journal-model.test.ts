import { describe, expect, it, vi } from 'vitest'
import type { ProfileMemoryJournalEntry } from '@tyco/shared'

import {
  createMemoryJournalModel,
  filterMemoryChanges,
  formatMemoryChangeTime,
  journalFileLabel,
  RECENT_MEMORY_CHANGE_COUNT,
  summarizeMemoryChange,
} from './memory-journal-model'

const entry = (
  patch: Partial<ProfileMemoryJournalEntry> = {}
): ProfileMemoryJournalEntry => ({
  journalFile: '2026-11_desk.log',
  timestampMs: 1,
  kind: 'add',
  file: 'core.md',
  added: [],
  removed: [],
  ...patch,
})

function setup() {
  const deps = {
    listFiles: vi.fn(async () => [
      { file: '2026-11_desk.log', bytes: 10, updatedAt: 2 },
      { file: '2026-10_desk.log', bytes: 10, updatedAt: 1 },
    ]),
    listChanges: vi.fn(async () => [
      entry({ journalFile: '2026-11_laptop.log' }),
    ]),
    open: vi.fn(async () => undefined),
    clear: vi.fn(async () => undefined),
    reportError: vi.fn(),
  }
  return { deps, journal: createMemoryJournalModel(deps) }
}

describe('summarizeMemoryChange', () => {
  it('tells the first added line without its bullet', () => {
    expect(
      summarizeMemoryChange(
        entry({ added: ['', '- Prefers tea'], removed: ['- Coffee'] })
      )
    ).toEqual({
      text: 'Prefers tea',
      isRemoval: false,
      addedCount: 2,
      removedCount: 1,
    })
  })

  it('tells a removal by its removed line', () => {
    const summary = summarizeMemoryChange(entry({ removed: ['- Old fact'] }))
    expect(summary.text).toBe('Old fact')
    expect(summary.isRemoval).toBe(true)
  })

  it('shortens a long line', () => {
    const summary = summarizeMemoryChange(entry({ added: ['x'.repeat(500)] }))
    expect(summary.text.length).toBe(160)
    expect(summary.text.endsWith('…')).toBe(true)
  })
})

describe('filterMemoryChanges', () => {
  const changes = [
    entry({ file: 'core.md', timestampMs: 3 }),
    entry({ file: 'tools.md', timestampMs: 2 }),
    entry({ file: 'core.md', timestampMs: 1 }),
  ]

  it('keeps the changes of one file, at most the limit', () => {
    expect(
      filterMemoryChanges(changes, 'core.md').map((c) => c.timestampMs)
    ).toEqual([3, 1])
    expect(filterMemoryChanges(changes, 'core.md', 1)).toHaveLength(1)
  })

  it('keeps every file without a filter', () => {
    expect(filterMemoryChanges(changes, '')).toHaveLength(3)
    expect(filterMemoryChanges(changes, '', 2)).toHaveLength(2)
  })
})

describe('journalFileLabel', () => {
  it('names the month and the device of a journal file', () => {
    expect(journalFileLabel('2026-11_laptop.log', 'en-US')).toBe(
      'November 2026 · laptop'
    )
    expect(journalFileLabel('2026-03_my_desk.log', 'en-US')).toBe(
      'March 2026 · my_desk'
    )
  })

  it('keeps a name it does not know', () => {
    expect(journalFileLabel('notes.txt', 'en-US')).toBe('notes.txt')
  })
})

describe('formatMemoryChangeTime', () => {
  const now = new Date(2026, 10, 28, 18, 0)

  it('tells only the time of a change today', () => {
    const today = new Date(2026, 10, 28, 9, 5).getTime()
    expect(formatMemoryChangeTime(today, 'en-US', now)).toBe('9:05 AM')
  })

  it('tells the date of an earlier change too', () => {
    const earlier = new Date(2026, 10, 12, 9, 5).getTime()
    expect(formatMemoryChangeTime(earlier, 'en-US', now)).toBe(
      '11/12/26, 9:05 AM'
    )
  })
})

describe('createMemoryJournalModel', () => {
  it('loads the latest changes, five unless told otherwise', async () => {
    const { deps, journal } = setup()
    await journal.loadChanges('doc')
    expect(deps.listChanges).toHaveBeenCalledWith(
      'doc',
      RECENT_MEMORY_CHANGE_COUNT
    )
    expect(journal.changes.value).toHaveLength(1)
    await journal.loadChanges('doc', 50)
    expect(deps.listChanges).toHaveBeenLastCalledWith('doc', 50)
  })

  it('loads the files and the changes side by side', async () => {
    const { journal } = setup()
    await Promise.all([journal.loadFiles('doc'), journal.loadChanges('doc')])
    expect(journal.files.value).toHaveLength(2)
    expect(journal.changes.value).toHaveLength(1)
    expect(journal.isLoading.value).toBe(false)
  })

  it('lists the files and lists them again after clearing', async () => {
    const { deps, journal } = setup()
    await journal.loadFiles('doc')
    expect(journal.files.value).toHaveLength(2)
    await journal.clear('doc')
    expect(deps.clear).toHaveBeenCalledWith('doc')
    expect(deps.listFiles).toHaveBeenCalledTimes(2)
  })

  it('keeps the result of the latest load only', async () => {
    const { deps, journal } = setup()
    let resolveFirst: (value: never[]) => void = () => {}
    deps.listFiles.mockImplementationOnce(
      () => new Promise((resolve) => (resolveFirst = resolve))
    )
    const first = journal.loadFiles('old')
    await journal.loadFiles('doc')
    resolveFirst([])
    await first
    expect(journal.files.value).toHaveLength(2)
  })

  it('reports a failure to open', async () => {
    const { deps, journal } = setup()
    deps.open.mockRejectedValueOnce(new Error('no editor'))
    await journal.open('doc', '2026-11_desk.log')
    expect(deps.reportError).toHaveBeenCalled()
  })
})
