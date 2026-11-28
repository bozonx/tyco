import { describe, expect, it } from 'vitest'

import { moveProfileTab, orderProfileTabs, sortByName } from './entity-order'

const item = (id: string, name = id) => ({ id, name })

describe('entity order', () => {
  it('sorts by name without case, numbers by value', () => {
    expect(
      sortByName([
        item('a', 'beta'),
        item('b', 'Alpha 10'),
        item('c', 'alpha 2'),
      ]).map(({ id }) => id)
    ).toEqual(['c', 'b', 'a'])
  })

  it('keeps equal names in a stable order', () => {
    expect(
      sortByName([item('w:x', 'Same'), item('x', 'Same')]).map(({ id }) => id)
    ).toEqual(['w:x', 'x'])
  })

  it('puts the tabs in the saved order, new ones last', () => {
    const profiles = [item('a'), item('b'), item('c'), item('d')]
    expect(
      orderProfileTabs(profiles, ['c', 'gone', 'a']).map(({ id }) => id)
    ).toEqual(['c', 'a', 'b', 'd'])
  })

  it('keeps the shown order without a saved one', () => {
    expect(orderProfileTabs([item('b'), item('a')], undefined)).toEqual([
      item('b'),
      item('a'),
    ])
  })

  it('moves a tab and keeps hidden profiles in place', () => {
    expect(
      moveProfileTab(['a', 'w:x', 'b', 'c'], ['a', 'b', 'c'], 2, 0)
    ).toEqual(['c', 'w:x', 'a', 'b'])
  })

  it('adds the shown profiles the order lacks', () => {
    expect(moveProfileTab([], ['a', 'b', 'c'], 0, 2)).toEqual(['b', 'c', 'a'])
  })

  it('drops the profiles that are gone', () => {
    expect(
      moveProfileTab(
        ['a', 'old', 'w:x', 'b'],
        ['a', 'b'],
        1,
        0,
        (id) => !id.includes(':')
      )
    ).toEqual(['b', 'w:x', 'a'])
  })
})
