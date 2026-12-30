import { describe, expect, it, vi } from 'vitest'

import { createSoundCaptureActivity } from './sound-capture-activity'

describe('createSoundCaptureActivity', () => {
  it('stays active until the current capture ends', () => {
    const change = vi.fn()
    const level = createSoundCaptureActivity(change)
    level({ sessionId: 1, isCapturing: true })
    level({ sessionId: 2, isCapturing: true })
    level({ sessionId: 1, isCapturing: false })
    expect(change.mock.calls).toEqual([[true]])
    level({ sessionId: 2, isCapturing: false })
    level({ sessionId: 2, isCapturing: true })
    expect(change.mock.calls).toEqual([[true], [false]])
  })
})
