import { describe, expect, it } from 'vitest'

import { withoutActions } from './action-references'

describe('withoutActions', () => {
  it('drops the picked page actions and clears the picked custom actions', () => {
    const result = withoutActions(
      {
        actionPages: [
          {
            inputMode: 'selection',
            slots: {
              q: { type: 'styling', stylingId: 'a' },
              w: { type: 'styling', stylingId: 'b' },
              e: { type: 'standard', actionId: 'copyToClipboard' },
            },
          },
        ],
        customActionSlots: [
          { action: { type: 'styling', stylingId: 'a' }, takesSelection: true },
          { action: null, takesSelection: false },
        ],
      },
      (action) => action.type === 'styling' && action.stylingId === 'a'
    )
    expect(result.actionPages[0]?.slots).toEqual({
      w: { type: 'styling', stylingId: 'b' },
      e: { type: 'standard', actionId: 'copyToClipboard' },
    })
    expect(result.customActionSlots).toEqual([
      { action: null, takesSelection: true },
      { action: null, takesSelection: false },
    ])
  })
})
