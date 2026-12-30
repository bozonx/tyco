/** Who spoke: the user at the microphone, or the other side of the call */
export type DialogSide = 'me' | 'remote'

import type { DialogAudioGap, DialogTranslationState } from '@tyco/shared'

export type { DialogTranslationState } from '@tyco/shared'

/** One piece of recognized speech of one side, on the dialog's clock */
export interface DialogSegment {
  id: string
  side: DialogSide
  /** Since the dialog started, by the audio of its channel */
  startMs: number
  endMs: number
  text: string
  /** `false`: the provider's current guess, which it still revises */
  isFinal: boolean
  isIncomplete?: boolean
  translation?: string
  translationState: DialogTranslationState
}

/** A divider marking a resumed dialog session */
export interface DialogSessionBreak {
  id: string
  timestampMs: number
  isRecording: boolean
  recordingFile?: string
  action?: 'started' | 'resumed'
  audioGap?: DialogAudioGap
}

/** Extend a contiguous interruption of the same side within a session. */
export function appendDialogAudioGap(
  breaks: readonly DialogSessionBreak[],
  nextId: () => string,
  timestampMs: number,
  audioGap: DialogAudioGap
): DialogSessionBreak[] {
  const next = [...breaks]
  let id: string | undefined
  for (let index = next.length - 1; index >= 0; index -= 1) {
    const previous = next[index]
    if (!previous.audioGap) break
    if (
      previous.audioGap.side !== audioGap.side ||
      previous.audioGap.isUnconfirmed !== audioGap.isUnconfirmed ||
      previous.audioGap.endMs < timestampMs ||
      previous.timestampMs > audioGap.endMs
    )
      continue
    timestampMs = Math.min(timestampMs, previous.timestampMs)
    audioGap = {
      ...audioGap,
      endMs: Math.max(audioGap.endMs, previous.audioGap.endMs),
    }
    id = previous.id
    next.splice(index, 1)
  }
  next.push({ id: id ?? nextId(), timestampMs, isRecording: false, audioGap })
  return next
}

/** An item in the dialog feed: either a turn of speech or a session break */
export type DialogFeedItem =
  | { type: 'turn'; turn: DialogTurn }
  | { type: 'break'; sessionBreak: DialogSessionBreak }

/** Speech of one side without the other side or a long pause in between */
export interface DialogTurn {
  /** The id of its first segment: stable while the turn grows */
  id: string
  side: DialogSide
  startMs: number
  endMs: number
  segments: DialogSegment[]
}

/** A pause longer than this starts a new turn of the same side */
export const DIALOG_TURN_PAUSE_MS = 1500

/**
 * Rebuilds the turns from the timestamps of both channels. A side that
 * interrupts the other leaves both turns open: each grows by its own speech,
 * and the turns are ordered by when they began.
 */
export function buildDialogTurns(
  segments: readonly DialogSegment[],
  pauseMs = DIALOG_TURN_PAUSE_MS,
  breaks: readonly DialogSessionBreak[] = [],
  options: { ordered?: boolean; previous?: readonly DialogTurn[] } = {}
): DialogTurn[] {
  const turns: DialogTurn[] = []
  const open = new Map<DialogSide, DialogTurn>()
  const splitBreaks = breaks
    .filter((item, index) => !(index === 0 && item.action === 'started'))
    .sort((a, b) => a.timestampMs - b.timestampMs)
  let breakIndex = 0
  const lastBreak = { me: -Infinity, remote: -Infinity }
  const ordered = options.ordered
    ? segments
    : [...segments].sort((a, b) => a.startMs - b.startMs)
  for (const segment of ordered) {
    while (splitBreaks[breakIndex]?.timestampMs <= segment.startMs) {
      const item = splitBreaks[breakIndex++]
      if (item.audioGap) lastBreak[item.audioGap.side] = item.timestampMs
      else lastBreak.me = lastBreak.remote = item.timestampMs
    }
    let turn = open.get(segment.side)
    const other = open.get(segment.side === 'me' ? 'remote' : 'me')
    // the other side took the word after this turn was over
    const isAnswered =
      other !== undefined &&
      turn !== undefined &&
      other.startMs >= turn.endMs &&
      segment.startMs >= other.startMs
    const isAcrossBreak =
      turn !== undefined && lastBreak[segment.side] > turn.startMs
    if (
      !turn ||
      segment.startMs - turn.endMs > pauseMs ||
      isAnswered ||
      isAcrossBreak
    ) {
      turn = {
        id: segment.id,
        side: segment.side,
        startMs: segment.startMs,
        endMs: segment.endMs,
        segments: [],
      }
      turns.push(turn)
      open.set(segment.side, turn)
    }
    turn.segments.push(segment)
    turn.endMs = Math.max(turn.endMs, segment.endMs)
  }
  if (!options.previous?.length) return turns
  const previousById = new Map(options.previous.map((turn) => [turn.id, turn]))
  return turns.map((turn) => {
    const previous = previousById.get(turn.id)
    if (
      previous &&
      previous.segments.length === turn.segments.length &&
      previous.segments.every(
        (segment, index) => segment === turn.segments[index]
      )
    )
      return previous
    return turn
  })
}

/** Interleaves turns and session breaks into an ordered feed. */
export function buildDialogFeedItems(
  turns: readonly DialogTurn[],
  breaks: readonly DialogSessionBreak[]
): DialogFeedItem[] {
  if (breaks.length === 0) {
    return turns.map((turn) => ({ type: 'turn', turn }))
  }
  if (turns.length === 0) {
    return [...breaks]
      .sort((a, b) => a.timestampMs - b.timestampMs)
      .map((sessionBreak) => ({ type: 'break', sessionBreak }))
  }

  const effectiveBreaks = [...breaks].sort(
    (a, b) => a.timestampMs - b.timestampMs
  )
  if (
    effectiveBreaks[0] &&
    !effectiveBreaks[0].audioGap &&
    effectiveBreaks[0].timestampMs > turns[0].startMs
  ) {
    effectiveBreaks[0] = {
      ...effectiveBreaks[0],
      timestampMs: turns[0].startMs,
    }
  }
  const items: DialogFeedItem[] = []
  let breakIndex = 0
  for (const turn of turns) {
    while (effectiveBreaks[breakIndex]?.timestampMs <= turn.startMs) {
      items.push({ type: 'break', sessionBreak: effectiveBreaks[breakIndex++] })
    }
    items.push({ type: 'turn', turn })
  }
  for (const sessionBreak of effectiveBreaks.slice(breakIndex)) {
    items.push({ type: 'break', sessionBreak })
  }
  return items
}
export function turnText(turn: DialogTurn): string {
  return joinTexts(turn.segments.map((segment) => segment.text))
}

/** The translation of a turn so far; empty while nothing is translated */
export function turnTranslation(turn: DialogTurn): string {
  return joinTexts(turn.segments.map((segment) => segment.translation ?? ''))
}

/** What of a turn waits for its translation: the latest words, as said */
export function turnUntranslatedText(turn: DialogTurn): string {
  return joinTexts(
    turn.segments
      .filter((segment) => segment.translationState !== 'complete')
      .map((segment) => segment.text)
  )
}

/** The latest turn of the other side: what the subtitles show */
export function lastRemoteTurn(
  turns: readonly DialogTurn[]
): DialogTurn | undefined {
  for (let index = turns.length - 1; index >= 0; index -= 1)
    if (turns[index].side === 'remote') return turns[index]
  return undefined
}

function joinTexts(texts: readonly string[]): string {
  return texts
    .map((text) => text.trim())
    .filter(Boolean)
    .join(' ')
}

/** A recognized piece of speech as a speech provider delivers it */
export type DialogTranscriptPart =
  | { type: 'partial'; text: string; startMs: number }
  | { type: 'final'; segment: { text: string; startMs: number; endMs: number } }

export interface DialogTranscriptDependencies {
  createId: () => string
  /** Every change of the segments, with all of them */
  onChange: (segments: readonly DialogSegment[]) => void
}

export interface DialogTranscript {
  readonly segments: readonly DialogSegment[]
  /**
   * Folds in what the provider of `side` recognized, its times shifted by
   * `offsetMs`: when its connection began on the dialog's clock. Returns the
   * settled segment of a final part.
   */
  apply: (
    side: DialogSide,
    part: DialogTranscriptPart,
    offsetMs: number
  ) => DialogSegment | undefined
  /**
   * Keeps the last guess of a side whose stream ended without a final part;
   * returns it, settled and marked incomplete.
   */
  finishDraft: (side: DialogSide) => DialogSegment | undefined
  update: (
    id: string,
    patch: Partial<Pick<DialogSegment, 'translation' | 'translationState'>>
  ) => void
  /** Replaces the transcript with previously saved settled segments */
  load: (next: readonly DialogSegment[]) => void
  clear: () => void
}

/**
 * The segments of a dialog. Each side has at most one guess, which the next
 * guess replaces and a final part settles.
 */
export function createDialogTranscript(
  deps: DialogTranscriptDependencies
): DialogTranscript {
  let segments: DialogSegment[] = []
  const draftIds = new Map<DialogSide, string>()
  const existingIds = new Set<string>()

  const commit = (next: DialogSegment[]) => {
    segments = next
    deps.onChange(segments)
  }

  const withoutDraft = (side: DialogSide) => {
    const draftId = draftIds.get(side)
    draftIds.delete(side)
    if (!draftId) return segments
    existingIds.delete(draftId)
    return segments.filter((item) => item.id !== draftId)
  }

  const finishDraft = (side: DialogSide) => {
    const id = draftIds.get(side)
    if (!id) return undefined
    draftIds.delete(side)
    let finished: DialogSegment | undefined
    commit(
      segments.map((segment) => {
        if (segment.id !== id) return segment
        finished = { ...segment, isFinal: true, isIncomplete: true }
        return finished
      })
    )
    return finished
  }

  const allocateId = () => {
    let id = deps.createId()
    let attempts = 0
    while (existingIds.has(id) && attempts < 1000) {
      id = deps.createId()
      attempts += 1
    }
    if (existingIds.has(id)) {
      id = `${id}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
    }
    return id
  }

  const insert = (rest: DialogSegment[], segment: DialogSegment) => {
    let low = 0
    let high = rest.length
    while (low < high) {
      const middle = (low + high) >>> 1
      if (rest[middle].startMs <= segment.startMs) low = middle + 1
      else high = middle
    }
    const next = rest === segments ? rest.slice() : rest
    next.splice(low, 0, segment)
    existingIds.add(segment.id)
    commit(next)
  }

  return {
    get segments() {
      return segments
    },
    apply(side, part, offsetMs) {
      const existingDraftId = draftIds.get(side)
      if (part.type === 'partial') {
        const text = part.text.trim()
        const rest = withoutDraft(side)
        if (!text) {
          if (rest !== segments) commit(rest)
          return undefined
        }
        const id = existingDraftId ?? allocateId()
        draftIds.set(side, id)
        const startMs = Math.max(offsetMs, part.startMs + offsetMs)
        insert(rest, {
          id,
          side,
          startMs,
          endMs: startMs,
          text,
          isFinal: false,
          translationState: 'idle',
        })
        return undefined
      }
      const text = part.segment.text.trim()
      if (!text) {
        // the provider settled on nothing: its guess was noise
        const rest = withoutDraft(side)
        if (rest !== segments) commit(rest)
        return undefined
      }
      const rest = withoutDraft(side)
      const startMs = Math.max(offsetMs, part.segment.startMs + offsetMs)
      const endMs = Math.max(startMs, part.segment.endMs + offsetMs)
      const segment: DialogSegment = {
        id: existingDraftId ?? allocateId(),
        side,
        startMs,
        endMs,
        text,
        isFinal: true,
        translationState: 'idle',
      }
      insert(rest, segment)
      return segment
    },
    finishDraft,
    update(id, patch) {
      const index = segments.findIndex((segment) => segment.id === id)
      if (index < 0) return
      const next = segments.slice()
      next[index] = { ...next[index], ...patch }
      commit(next)
    },
    load(next) {
      draftIds.clear()
      existingIds.clear()
      const ordered = next
        .map((segment) => {
          existingIds.add(segment.id)
          return { ...segment }
        })
        .sort((a, b) => a.startMs - b.startMs)
      commit(ordered)
    },
    clear() {
      draftIds.clear()
      existingIds.clear()
      commit([])
    },
  }
}
