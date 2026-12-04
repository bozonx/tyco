import { describe, expect, it, vi } from 'vitest'

import { createVoiceReleaseSignals } from './voice-release-signals'

function setup() {
  const deferred: (() => void)[] = []
  const signals = createVoiceReleaseSignals({
    defer: (run) => deferred.push(run),
  })
  const runDeferred = () => deferred.splice(0).forEach((run) => run())
  return { signals, runDeferred }
}

describe('voice release signals', () => {
  it('hands a release to the input of its activation', () => {
    const { signals } = setup()
    const handler = vi.fn((id: number) => id === 7)
    signals.subscribe(handler)
    signals.deliver(7)
    expect(handler).toHaveBeenCalledWith(7)
  })

  it('keeps a release that came before its input listened', () => {
    const { signals, runDeferred } = setup()
    signals.deliver(7)
    const handler = vi.fn((id: number) => id === 7)
    signals.subscribe(handler)
    // not before the input's own mount hooks have started the recording
    expect(handler).not.toHaveBeenCalled()
    runDeferred()
    expect(handler).toHaveBeenCalledWith(7)
    // taken once
    const later = vi.fn(() => true)
    signals.subscribe(later)
    runDeferred()
    expect(later).not.toHaveBeenCalled()
  })

  it('leaves a kept release of another activation alone', () => {
    const { signals, runDeferred } = setup()
    signals.deliver(7)
    const other = vi.fn((id: number) => id === 8)
    signals.subscribe(other)
    runDeferred()
    expect(other).toHaveReturnedWith(false)
    const own = vi.fn((id: number) => id === 7)
    signals.subscribe(own)
    runDeferred()
    expect(own).toHaveReturnedWith(true)
  })

  it('does not replay to an input that unsubscribed meanwhile', () => {
    const { signals, runDeferred } = setup()
    signals.deliver(7)
    const handler = vi.fn(() => true)
    const unsubscribe = signals.subscribe(handler)
    unsubscribe()
    runDeferred()
    expect(handler).not.toHaveBeenCalled()
  })
})
