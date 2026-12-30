import { describe, expect, it } from 'vitest'

import {
  exportDialogTranscript,
  formatDialogClock,
  formatDialogDateTime,
} from './dialog-export'
import type { DialogSegment } from './dialog-transcript'

const labels = { me: 'Me', remote: 'Remote', translation: 'Translation' }
const formatTime = (ms: number) => `00:${String(ms / 1000).padStart(2, '0')}`

function segment(
  patch: Partial<DialogSegment> & Pick<DialogSegment, 'id' | 'side'>
): DialogSegment {
  return {
    startMs: 0,
    endMs: 0,
    text: patch.id,
    isFinal: true,
    translationState: 'idle',
    ...patch,
  }
}

describe('exportDialogTranscript', () => {
  it('writes a block per turn with localized labels', () => {
    const segments = [
      segment({
        id: 'Can we move the release?',
        side: 'remote',
        startMs: 3000,
        translation: 'Можем сдвинуть релиз?',
      }),
      segment({ id: 'Yes', side: 'me', startMs: 9000 }),
    ]
    expect(
      exportDialogTranscript(segments, {
        labels,
        formatTime,
        includeTranslation: true,
      })
    ).toBe(
      [
        '[00:03] Remote: Can we move the release?',
        '        Translation: Можем сдвинуть релиз?',
        '[00:09] Me: Yes',
      ].join('\n')
    )
    expect(
      exportDialogTranscript(segments, {
        labels,
        formatTime,
        includeTranslation: false,
      })
    ).toBe('[00:03] Remote: Can we move the release?\n[00:09] Me: Yes')
  })

  it('exports the side and boundaries of an unconfirmed interval', () => {
    const text = exportDialogTranscript(
      [
        segment({ id: 'Before', side: 'remote', startMs: 1000, endMs: 2000 }),
        segment({ id: 'After', side: 'remote', startMs: 3000, endMs: 4000 }),
      ],
      {
        labels: { ...labels, interrupted: 'Unconfirmed' },
        formatTime,
        includeTranslation: false,
        breaks: [
          {
            id: 'gap',
            timestampMs: 2000,
            isRecording: false,
            audioGap: { side: 'remote', endMs: 3000, isUnconfirmed: true },
          },
        ],
      }
    )
    expect(text).toBe(
      [
        '[00:01] Remote: Before',
        '--- Remote · Unconfirmed · 00:02 – 00:03 ---',
        '[00:03] Remote: After',
      ].join('\n')
    )
  })

  it('leaves out turns without text', () => {
    expect(
      exportDialogTranscript([segment({ id: 'x', side: 'me', text: ' ' })], {
        labels,
        includeTranslation: true,
      })
    ).toBe('')
  })

  it('leaves out the guesses that are not settled', () => {
    expect(
      exportDialogTranscript(
        [
          segment({ id: 'Settled', side: 'remote' }),
          segment({
            id: 'guess',
            side: 'remote',
            startMs: 1000,
            isFinal: false,
          }),
        ],
        { labels, formatTime, includeTranslation: true }
      )
    ).toBe('[00:00] Remote: Settled')
  })

  it('adds the date when the dialog spans several days', () => {
    const day = new Date(2026, 11, 4, 23, 59, 0).getTime()
    const nextDay = new Date(2026, 11, 5, 0, 1, 0).getTime()
    const text = exportDialogTranscript(
      [
        segment({ id: 'late', side: 'remote', startMs: day }),
        segment({ id: 'early', side: 'me', startMs: nextDay }),
      ],
      { includeTranslation: false, labels }
    )
    expect(text).toBe(
      [
        `[${formatDialogDateTime(day)}] Remote: late`,
        `[${formatDialogDateTime(nextDay)}] Me: early`,
      ].join('\n')
    )
    expect(formatDialogDateTime(day)).toBe('2026-12-04 23:59:00')
  })

  it('writes the clock time of a turn', () => {
    const epochMs = new Date(2026, 10, 20, 9, 5, 7).getTime()
    expect(formatDialogClock(epochMs)).toBe('09:05:07')
  })

  it('formats breaks with distinct labels for started and resumed listening/recording', () => {
    const segments = [
      segment({ id: 'Hello', side: 'me', startMs: 1000 }),
      segment({ id: 'Hi', side: 'remote', startMs: 5000 }),
    ]
    const breaks = [
      {
        id: 'b1',
        timestampMs: 0,
        isRecording: false,
        action: 'started' as const,
      },
      {
        id: 'b2',
        timestampMs: 4000,
        isRecording: true,
        action: 'resumed' as const,
      },
    ]
    const result = exportDialogTranscript(segments, {
      labels: {
        ...labels,
        sessionStartedListening: 'Listening started',
        sessionResumedRecording: 'Recording resumed',
      },
      formatTime,
      includeTranslation: false,
      breaks,
    })
    expect(result).toBe(
      [
        '--- Listening started · 00:00 ---',
        '[00:01] Me: Hello',
        '--- Recording resumed · 00:04 ---',
        '[00:05] Remote: Hi',
      ].join('\n')
    )
  })

  it('places break before turn even when starting at the same millisecond', () => {
    const segments = [segment({ id: 'Hello', side: 'me', startMs: 1000 })]
    const breaks = [
      {
        id: 'b1',
        timestampMs: 1000,
        isRecording: false,
        action: 'started' as const,
      },
    ]
    const result = exportDialogTranscript(segments, {
      labels: { ...labels, sessionStartedListening: 'Listening started' },
      formatTime,
      includeTranslation: false,
      breaks,
    })
    expect(result).toBe(
      ['--- Listening started · 00:01 ---', '[00:01] Me: Hello'].join('\n')
    )
  })
})
