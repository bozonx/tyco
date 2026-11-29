import { describe, expect, it } from 'vitest'
import { createHistorySearch, foldSearchText } from './history-search'

describe('history search', () => {
  it('ignores case, diacritics and ё', () => {
    expect(foldSearchText('Café Ёлка')).toBe('cafe елка')
    expect(createHistorySearch('cafe елка').matches(['Ёлка у CAFÉ'])).toBe(true)
  })

  it('finds every word in any order and in any field', () => {
    const search = createHistorySearch('anna letter')
    expect(search.matches(['The letter is ready', 'Anna'])).toBe(true)
    expect(search.matches(['The letter is ready'])).toBe(false)
  })

  it('matches a quoted part as a phrase', () => {
    const search = createHistorySearch('"ready letter"')
    expect(search.matches(['the letter is ready'])).toBe(false)
    expect(search.matches(['a ready letter'])).toBe(true)
  })

  it('matches everything for an empty query', () => {
    const search = createHistorySearch('  ')
    expect(search.isEmpty).toBe(true)
    expect(search.matches(['anything'])).toBe(true)
  })
})
