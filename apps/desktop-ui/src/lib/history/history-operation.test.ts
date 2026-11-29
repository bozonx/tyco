import { describe, expect, it } from 'vitest'
import { historyOperationOf } from './history-operation'

describe('historyOperationOf', () => {
  it('keeps styling and transformation apart from AI commands', () => {
    expect(historyOperationOf('core.styling')).toBe('styling')
    expect(historyOperationOf('core.transformation')).toBe('transformation')
    expect(historyOperationOf('core.aiTask')).toBe('aiTask')
    expect(historyOperationOf('core.profileTask')).toBe('aiTask')
  })

  it('has no operation for one that does not rewrite the text', () => {
    expect(historyOperationOf('example.plugin.run')).toBeUndefined()
  })
})
