import { describe, expect, it, vi } from 'vitest'
import type { ProfileMemoryJournalEntry } from '@tyco/shared'

import {
  createMemoryJournalModel,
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

describe('createMemoryJournalModel', () => {
  it('loads the latest changes and opens the file of the newest', async () => {
    const { deps, journal } = setup()
    await journal.loadChanges('doc')
    expect(deps.listChanges).toHaveBeenCalledWith(
      'doc',
      RECENT_MEMORY_CHANGE_COUNT
    )
    await journal.openLatest('doc')
    expect(deps.open).toHaveBeenCalledWith('doc', '2026-11_laptop.log')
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
