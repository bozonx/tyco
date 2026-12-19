import { describe, expect, it } from 'vitest'
import type { EditorHistoryItem } from '@tyco/shared'

import {
  HISTORY_FILTERS,
  availableHistoryFilters,
  filterEditorHistory,
  filterHistoryByProfile,
  historyFilterOfOrigin,
  isProblemHistoryItem,
} from './history-filter'

const item = (
  id: string,
  patch: Partial<EditorHistoryItem> = {}
): EditorHistoryItem => ({
  id,
  text: id,
  kind: 'draft',
  createdAt: 1,
  isResultApplied: false,
  ...patch,
})

describe('history filter', () => {
  const items = [
    item('typed', { origin: 'quickInput' }),
    item('sent', { origin: 'quickInput', kind: 'output' }),
    item('dictated', { origin: 'voice', kind: 'source', result: 'Dictated.' }),
    item('applied', {
      origin: 'voice',
      kind: 'source',
      result: 'Applied.',
      isResultApplied: true,
    }),
    item('voiceCmd', {
      origin: 'voice',
      kind: 'source',
      operation: 'translation',
      instruction: { text: 'Translate', inputKind: 'voice' },
      result: 'Translated.',
      isResultApplied: true,
    }),
    item('aiResult', {
      kind: 'source',
      operation: 'aiTask',
      result: 'Done.',
      isResultApplied: true,
    }),
    item('failed', {
      kind: 'source',
      operation: 'translation',
      failure: { kind: 'error', message: 'No connection' },
    }),
    item('old'),
  ]
  const ids = (list: EditorHistoryItem[]) => list.map(({ id }) => id)

  it('offers only the categories with matching entries', () => {
    const answer = item('answer', { kind: 'output', origin: 'quickAiRequest' })
    expect(availableHistoryFilters([])).toEqual(['all'])
    expect(availableHistoryFilters([answer])).toEqual(['all'])
    expect(availableHistoryFilters([items[4], items[6]])).toEqual([
      'all',
      'textProcessing',
      'commands',
      'problems',
    ])
    expect(
      availableHistoryFilters([
        items[1],
        item('plugin', { kind: 'output', origin: 'plugin' }),
      ])
    ).toEqual(['all', 'input', 'plugins'])
  })

  it('shows every entry, old ones without an origin too, by default', () => {
    expect(ids(filterEditorHistory(items, 'all'))).toEqual([
      'typed',
      'sent',
      'dictated',
      'applied',
      'voiceCmd',
      'aiResult',
      'failed',
      'old',
    ])
  })

  it('groups typed, dictated and transcribed text as input', () => {
    const withListen = [
      ...items,
      item('editorDraft', { origin: 'editor', kind: 'draft' }),
      item('heard', { origin: 'listen', kind: 'transcript' }),
    ]
    expect(ids(filterEditorHistory(withListen, 'input'))).toEqual([
      'typed',
      'sent',
      'dictated',
      'applied',
      'editorDraft',
      'heard',
    ])
  })

  it('groups the AI operations that rewrite the text', () => {
    const processed = [
      item('corrected', { kind: 'source', operation: 'correction' }),
      item('styled', { kind: 'source', operation: 'styling' }),
      item('transformed', { kind: 'source', operation: 'transformation' }),
      item('dictation', { kind: 'source', operation: 'voiceCorrection' }),
      ...items,
    ]
    expect(ids(filterEditorHistory(processed, 'textProcessing'))).toEqual([
      'corrected',
      'styled',
      'transformed',
      'voiceCmd',
      'failed',
    ])
  })

  it('groups AI commands, voice commands and every kind of command run', () => {
    const runs = [
      ...items,
      item('external', { kind: 'source', origin: 'externalRun' }),
      item('quiet', { kind: 'source', origin: 'quietRun' }),
      item('internal', { kind: 'source', origin: 'commandRun' }),
    ]
    expect(ids(filterEditorHistory(runs, 'commands'))).toEqual([
      'voiceCmd',
      'aiResult',
      'external',
      'quiet',
      'internal',
    ])
  })

  it('shows the entries plugins added', () => {
    const withPlugin = [
      ...items,
      item('note', { kind: 'output', origin: 'plugin', pluginId: 'x.notes' }),
    ]
    expect(ids(filterEditorHistory(withPlugin, 'plugins'))).toEqual(['note'])
  })

  it('keeps quick request answers to all only', () => {
    const answer = item('answer', { kind: 'output', origin: 'quickAiRequest' })
    for (const filter of HISTORY_FILTERS.filter((id) => id !== 'all'))
      expect(filterEditorHistory([answer], filter)).toEqual([])
  })

  it('opens on the filter of an origin', () => {
    expect(historyFilterOfOrigin('quietRun')).toBe('commands')
    expect(historyFilterOfOrigin('editor')).toBe('input')
    expect(historyFilterOfOrigin('voice')).toBe('input')
    expect(historyFilterOfOrigin('plugin')).toBe('plugins')
    expect(historyFilterOfOrigin('quickAiRequest')).toBe('all')
    expect(historyFilterOfOrigin(null)).toBe('all')
  })

  it('shows only failed command runs in problems', () => {
    const runs = [
      item('done', { kind: 'source', origin: 'externalRun', result: 'Done' }),
      item('stopped', {
        kind: 'source',
        origin: 'externalRun',
        failure: { kind: 'cancelled' },
      }),
      item('timeout', {
        kind: 'source',
        origin: 'commandRun',
        failure: { kind: 'timeout' },
      }),
    ]
    expect(ids(filterEditorHistory(runs, 'problems'))).toEqual([
      'stopped',
      'timeout',
    ])
  })

  it('keeps drafts, failed operations and results that never left the app', () => {
    expect(ids(filterEditorHistory(items, 'problems'))).toEqual([
      'typed',
      'dictated',
      'failed',
      'old',
    ])
    expect(
      isProblemHistoryItem({ kind: 'output', isResultApplied: false })
    ).toBe(false)
  })

  it('excludes editor drafts from problems and includes failed applied sources', () => {
    expect(
      isProblemHistoryItem({
        kind: 'draft',
        origin: 'editor',
        isResultApplied: false,
      })
    ).toBe(false)
    expect(
      isProblemHistoryItem({
        kind: 'source',
        origin: 'voice',
        isResultApplied: true,
        failure: { kind: 'error', message: 'Offline' },
      })
    ).toBe(true)
  })

  it('narrows by profile, or to the entries made without one', () => {
    const byProfile = [
      item('work', { profileId: 'work' }),
      item('home', { profileId: 'home' }),
      item('plain'),
    ]
    expect(ids(filterHistoryByProfile(byProfile, 'all'))).toEqual([
      'work',
      'home',
      'plain',
    ])
    expect(ids(filterHistoryByProfile(byProfile, 'work'))).toEqual(['work'])
    expect(ids(filterHistoryByProfile(byProfile, 'none'))).toEqual(['plain'])
  })
})
