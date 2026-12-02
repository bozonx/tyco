import {
  DIALOG_TURN_PAUSE_MS,
  type DialogSegment,
  type DialogSide,
} from './dialog-transcript'

/** How many earlier lines of the dialog the translation sees as context */
export const DIALOG_TRANSLATION_CONTEXT_SIZE = 6
/** How many waiting segments one request may take, so a backlog catches up */
export const DIALOG_TRANSLATION_BATCH_SIZE = 6
const DIALOG_TRANSLATION_MAX_PENDING = 12
const DIALOG_TRANSLATION_TIMEOUT_MS = 15_000
const DIALOG_TRANSLATION_MAX_WAIT_MS = 15_000

/** An earlier line of the dialog, of either side */
export interface DialogContextLine {
  side: DialogSide
  text: string
}

export interface DialogTranslationRequest {
  text: string
  targetLanguage: string
  /** The latest earlier lines of both sides, oldest first */
  context: readonly DialogContextLine[]
  signal: AbortSignal
}

export interface DialogTranslationDependencies {
  translate: (request: DialogTranslationRequest) => Promise<string>
  /** The language to translate into now; empty: translation is off */
  targetLanguage: () => string
  onUpdate: (
    id: string,
    patch: Pick<DialogSegment, 'translationState'> &
      Partial<Pick<DialogSegment, 'translation'>>
  ) => void
  getSegments: () => readonly DialogSegment[]
  canBatch?: (previous: DialogSegment, next: DialogSegment) => boolean
  onFailure?: (segments: readonly DialogSegment[], error: unknown) => void
  contextSize?: number
  batchSize?: number
}

export interface DialogTranslationQueue {
  /**
   * Takes a settled segment: the other side's is translated, the user's only
   * gives context to what follows
   */
  enqueue: (segment: DialogSegment) => void
  /** Translates a segment whose translation failed once more */
  retry: (segment: DialogSegment) => void
  /** Forgets what waits and what was said: a new dialog begins */
  clear: () => void
  /** Resolves once nothing waits */
  idle: () => Promise<void>
}

interface PendingSegment {
  segment: DialogSegment
  queuedAtMs: number
  /** How many lines of the user came before it: a reply ends a batch */
  ownLinesBefore: number
  isRetry?: boolean
}

async function translateWithinDeadline(
  translate: DialogTranslationDependencies['translate'],
  request: DialogTranslationRequest
): Promise<string> {
  const deadline = new AbortController()
  const signal = AbortSignal.any([request.signal, deadline.signal])
  const timer = setTimeout(
    () =>
      deadline.abort(
        new DOMException('Dialog translation timed out', 'TimeoutError')
      ),
    DIALOG_TRANSLATION_TIMEOUT_MS
  )
  let onAbort!: () => void
  try {
    const cancelled = new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason)
      signal.addEventListener('abort', onAbort, { once: true })
    })
    return await Promise.race([cancelled, translate({ ...request, signal })])
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', onAbort)
  }
}

/**
 * Translates the settled speech of the other side in the order it was said.
 * While a request runs, what the other side says next waits; the next request
 * groups nearby segments. Superseded backlog remains available to retry.
 */
export function createDialogTranslationQueue(
  deps: DialogTranslationDependencies
): DialogTranslationQueue {
  const contextSize = deps.contextSize ?? DIALOG_TRANSLATION_CONTEXT_SIZE
  const batchSize = deps.batchSize ?? DIALOG_TRANSLATION_BATCH_SIZE
  let pending: PendingSegment[] = []
  let ownLines = 0
  let controller = new AbortController()
  let running: Promise<void> | undefined

  /** The next segments that read as one: no reply or long pause in between */
  const takeBatch = (): DialogSegment[] => {
    const first = pending.shift()!
    const batch = [first]
    while (pending.length > 0 && batch.length < batchSize) {
      const previous = batch[batch.length - 1]
      const next = pending[0]
      const isTogether =
        !first.isRetry &&
        !next.isRetry &&
        next.ownLinesBefore === previous.ownLinesBefore &&
        next.segment.startMs - previous.segment.endMs <= DIALOG_TURN_PAUSE_MS &&
        (deps.canBatch?.(previous.segment, next.segment) ?? true)
      if (!isTogether) break
      batch.push(pending.shift()!)
    }
    return batch.map((item) => item.segment)
  }

  const fail = (segments: readonly DialogSegment[], error?: unknown) => {
    if (error !== undefined) deps.onFailure?.(segments, error)
    for (const segment of segments)
      deps.onUpdate(segment.id, { translationState: 'failed' })
  }

  const run = async (signal: AbortSignal) => {
    while (pending.length > 0 && !signal.aborted) {
      const cutoffMs = Date.now() - DIALOG_TRANSLATION_MAX_WAIT_MS
      if (pending[0].queuedAtMs < cutoffMs) {
        fail([pending.shift()!.segment])
        continue
      }
      const segments = takeBatch()
      const targetLanguage = deps.targetLanguage().trim()
      if (!targetLanguage) {
        for (const segment of segments)
          deps.onUpdate(segment.id, { translationState: 'idle' })
        continue
      }
      const text = segments.map((segment) => segment.text).join(' ')
      const timeline = deps
        .getSegments()
        .filter((segment) => segment.isFinal)
        .sort((a, b) => a.startMs - b.startMs)
      const index = timeline.findIndex(({ id }) => id === segments[0].id)
      const context =
        index < 0
          ? []
          : timeline
              .slice(Math.max(0, index - contextSize), index)
              .map(({ side, text }) => ({ side, text }))
      try {
        const translation = await translateWithinDeadline(deps.translate, {
          text,
          targetLanguage,
          context,
          signal,
        })
        if (signal.aborted) return
        if (!translation.trim()) throw new Error('Dialog translation is empty')
        // the first segment carries the whole translation, the turn joins them
        segments.forEach((segment, index) =>
          deps.onUpdate(segment.id, {
            translationState: 'complete',
            translation: index === 0 ? translation.trim() : '',
          })
        )
      } catch (error) {
        if (signal.aborted) return
        fail(segments, error)
      }
    }
  }

  const ensureRunning = () => {
    if (running) return
    const signal = controller.signal
    const current: Promise<void> = run(signal).finally(() => {
      // a cleared queue may run again already: that run is not this one
      if (running !== current) return
      running = undefined
      if (pending.length > 0 && !signal.aborted) ensureRunning()
    })
    running = current
  }

  const queue = (segment: DialogSegment, isRetry = false) => {
    deps.onUpdate(segment.id, { translationState: 'pending' })
    pending.push({
      segment,
      queuedAtMs: Date.now(),
      ownLinesBefore: ownLines,
      isRetry,
    })
    if (pending.length > DIALOG_TRANSLATION_MAX_PENDING) {
      const oldest = pending.shift()!
      fail([oldest.segment])
    }
    ensureRunning()
  }

  return {
    enqueue(segment) {
      if (!segment.isFinal) return
      if (segment.side === 'me') {
        ownLines += 1
        return
      }
      if (!deps.targetLanguage().trim()) return
      queue(segment)
    },
    retry(segment) {
      if (segment.side !== 'remote' || !segment.isFinal) return
      if (!deps.targetLanguage().trim()) return
      // a retried segment stands alone: what came after it is said already
      ownLines += 1
      queue(segment, true)
      ownLines += 1
    },
    clear() {
      controller.abort()
      controller = new AbortController()
      pending = []
      ownLines = 0
      running = undefined
    },
    async idle() {
      while (running) await running
    },
  }
}
