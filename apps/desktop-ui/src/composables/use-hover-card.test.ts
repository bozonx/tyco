import { effectScope } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  HOVER_CARD_CLOSE_DELAY_MS,
  HOVER_CARD_OPEN_DELAY_MS,
  useHoverCard,
} from './use-hover-card'

describe('useHoverCard', () => {
  const first = document.createElement('button')
  const second = document.createElement('button')

  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  function setup() {
    const scope = effectScope()
    const card = scope.run(() => useHoverCard<string>())!
    return { card, scope }
  }

  it('opens after the pointer rests on a trigger', () => {
    const { card } = setup()
    card.enter('a', first)
    vi.advanceTimersByTime(HOVER_CARD_OPEN_DELAY_MS - 1)
    expect(card.target.value).toBeNull()
    vi.advanceTimersByTime(1)
    expect(card.target.value).toEqual({ key: 'a', anchor: first })
  })

  it('stays closed when the pointer passes by', () => {
    const { card } = setup()
    card.enter('a', first)
    card.leave()
    vi.advanceTimersByTime(HOVER_CARD_OPEN_DELAY_MS)
    expect(card.target.value).toBeNull()
  })

  it('stays open while the pointer moves onto the card', () => {
    const { card } = setup()
    card.enter('a', first)
    vi.advanceTimersByTime(HOVER_CARD_OPEN_DELAY_MS)
    card.leave()
    card.keep()
    vi.advanceTimersByTime(HOVER_CARD_CLOSE_DELAY_MS)
    expect(card.target.value?.key).toBe('a')

    card.leave()
    vi.advanceTimersByTime(HOVER_CARD_CLOSE_DELAY_MS)
    expect(card.target.value).toBeNull()
  })

  it('moves at once to another trigger while open', () => {
    const { card } = setup()
    card.enter('a', first)
    vi.advanceTimersByTime(HOVER_CARD_OPEN_DELAY_MS)
    card.leave()
    card.enter('b', second)
    expect(card.target.value).toEqual({ key: 'b', anchor: second })
    vi.advanceTimersByTime(HOVER_CARD_CLOSE_DELAY_MS)
    expect(card.target.value?.key).toBe('b')
  })

  it('closes at once and forgets its timers with its scope', () => {
    const { card, scope } = setup()
    card.enter('a', first)
    vi.advanceTimersByTime(HOVER_CARD_OPEN_DELAY_MS)
    card.close()
    expect(card.target.value).toBeNull()

    card.enter('a', first)
    scope.stop()
    vi.advanceTimersByTime(HOVER_CARD_OPEN_DELAY_MS)
    expect(card.target.value).toBeNull()
  })
})
