import { describe, expect, it } from 'vitest'

import { planDialogRunStart } from './dialog-run-start'

const base = {
  startedAtMs: 1_000,
  breakId: 'break-1',
  isRecordingFailedEarly: false,
  sessionBreaks: [],
  hasSegments: false,
  incompleteRecordingFiles: [],
}

describe('planDialogRunStart', () => {
  it('starts a dialog with its first session', () => {
    const plan = planDialogRunStart({ ...base, recordingFile: 'a.opus' })
    expect(plan.isFirstRun).toBe(true)
    expect(plan.sessionBreaks).toEqual([
      {
        id: 'break-1',
        timestampMs: 1_000,
        isRecording: true,
        recordingFile: 'a.opus',
        action: 'started',
      },
    ])
    expect(plan.activeRecording).toEqual({ file: 'a.opus', startedAtMs: 1_000 })
    expect(plan.incompleteRecordingFiles).toEqual([])
  })

  it('resumes a dialog, and starts its first recording', () => {
    const first = planDialogRunStart(base)
    const resumed = planDialogRunStart({
      ...base,
      breakId: 'break-2',
      startedAtMs: 2_000,
      sessionBreaks: first.sessionBreaks,
      hasSegments: true,
    })
    expect(resumed.isFirstRun).toBe(false)
    expect(resumed.sessionBreaks.at(-1)?.action).toBe('resumed')
    const recorded = planDialogRunStart({
      ...base,
      breakId: 'break-3',
      startedAtMs: 3_000,
      sessionBreaks: resumed.sessionBreaks,
      hasSegments: true,
      recordingFile: 'b.opus',
    })
    expect(recorded.sessionBreaks).toHaveLength(3)
    expect(recorded.sessionBreaks.at(-1)?.action).toBe('started')
    const again = planDialogRunStart({
      ...base,
      breakId: 'break-4',
      sessionBreaks: recorded.sessionBreaks,
      hasSegments: true,
      recordingFile: 'c.opus',
    })
    expect(again.sessionBreaks.at(-1)?.action).toBe('resumed')
  })

  it('marks a partial recording while keeping it active', () => {
    const plan = planDialogRunStart({
      ...base,
      recordingFile: 'a.opus',
      isRecordingPartialEarly: true,
    })
    expect(plan.activeRecording?.file).toBe('a.opus')
    expect(plan.incompleteRecordingFiles).toEqual(['a.opus'])
  })

  it('marks a recording that failed before the session ran', () => {
    const plan = planDialogRunStart({
      ...base,
      recordingFile: 'a.opus',
      isRecordingFailedEarly: true,
      incompleteRecordingFiles: ['old.opus'],
    })
    expect(plan.activeRecording).toBeUndefined()
    expect(plan.incompleteRecordingFiles).toEqual(['old.opus', 'a.opus'])
  })
})
