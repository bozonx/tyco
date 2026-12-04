import { describe, expect, it } from 'vitest'

import { withoutRuleItems } from './rule-libraries'
import type { UserConfig } from '@tyco/shared'

const rule = (id: string) => ({ id, name: id, rule: `Rule ${id}` })

const config = (): Pick<
  UserConfig,
  'transformations' | 'styling' | 'actionPages' | 'customActionSlots'
> => ({
  transformations: { items: [rule('t')], slots: { q: 't' } },
  styling: { items: [rule('a'), rule('b')], slots: { q: 'a', w: 'b' } },
  actionPages: [
    {
      inputMode: 'selection',
      slots: {
        q: { type: 'styling', stylingId: 'a' },
        w: { type: 'transformation', transformationId: 't' },
      },
    },
  ],
  customActionSlots: [
    { action: { type: 'styling', stylingId: 'a' }, takesSelection: true },
  ],
})

describe('withoutRuleItems', () => {
  it('removes the rules, their slots and the actions that run them', () => {
    const result = withoutRuleItems(config(), 'styling', ['a'])
    expect(result.styling).toEqual({ items: [rule('b')], slots: { w: 'b' } })
    expect(result.actionPages?.[0]?.slots).toEqual({
      w: { type: 'transformation', transformationId: 't' },
    })
    expect(result.customActionSlots?.[0]?.action).toBeNull()
    expect(result.transformations).toBeUndefined()
  })

  it('keeps the actions of the other library with the same id', () => {
    const result = withoutRuleItems(config(), 'transformations', ['a'])
    expect(result.actionPages?.[0]?.slots).toEqual(
      config().actionPages[0]?.slots
    )
  })
})
