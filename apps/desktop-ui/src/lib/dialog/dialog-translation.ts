import type { DialogSegment, DialogSide } from './dialog-transcript'

/** How many earlier lines of the dialog the translation sees as context */
export const DIALOG_TRANSLATION_CONTEXT_SIZE = 6
const DIALOG_TRANSLATION_MAX_PENDING = 12
/** How many segments are translated at once */
export const DIALOG_TRANSLATION_CONCURRENCY = 2
const DIALOG_TRANSLATION_TIMEOUT_MS = 15_000
const DIALOG_TRANSLATION_MAX_WAIT_MS = 15_000
const DIALOG_TRANSLATION_DRAIN_MS = 15_000

export interface DialogContextLine {
  side: DialogSide
  text: string
}

export interface DialogTranslationRequest {
  text: string
  targetLanguage: string
  context: readonly DialogContextLine[]
  signal: AbortSignal
}

export interface DialogTranslationDependencies {
  translate: (request: DialogTranslationRequest) => Promise<string>
  targetLanguage: () => string
  onUpdate: (
    id: string,
    patch: Pick<DialogSegment, 'translationState'> &
      Partial<Pick<DialogSegment, 'translation'>>
  ) => void
  /** The transcript in timestamp order, including interim segments. */
  getSegments: () => readonly DialogSegment[]
  onFailure?: (segments: readonly DialogSegment[], error: unknown) => void
  onSkipped?: (segment: DialogSegment) => void
  contextSize?: number
  /** How many segments are translated at once; 2 by default */
  concurrency?: number
  /** How long one translation may take; 15 s by default */
  timeoutMs?: number
}

interface PendingSegment {
  segment: DialogSegment
  queuedAtMs: number
}

function earlierLines(
  timeline: readonly DialogSegment[],
  segment: DialogSegment,
  limit: number
): DialogContextLine[] {
  let low = 0
  let high = timeline.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (timeline[middle].startMs < segment.startMs) low = middle + 1
    else high = middle
  }
  while (
    timeline[low]?.startMs === segment.startMs &&
    timeline[low].id !== segment.id
  )
    low += 1
  if (timeline[low]?.id !== segment.id) return []

  const context: DialogContextLine[] = []
  for (let index = low - 1; index >= 0 && context.length < limit; index -= 1) {
    const { isFinal, side, text } = timeline[index]
    if (isFinal) context.push({ side, text })
  }
  return context.reverse()
}

async function translateWithinDeadline(
  translate: DialogTranslationDependencies['translate'],
  request: DialogTranslationRequest,
  timeoutMs: number
): Promise<string> {
  request.signal.throwIfAborted()
  // one signal for the caller and the deadline; `AbortSignal.any` is missing
  // in older WebKitGTK
  const combined = new AbortController()
  const signal = combined.signal
  const forwardAbort = () => combined.abort(request.signal.reason)
  request.signal.addEventListener('abort', forwardAbort, { once: true })
  const timer = setTimeout(
    () =>
      combined.abort(
        new DOMException('Dialog translation timed out', 'TimeoutError')
      ),
    timeoutMs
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
    request.signal.removeEventListener('abort', forwardAbort)
    signal.removeEventListener('abort', onAbort)
  }
}

/**
 * Each result belongs to one stable speech segment. Turns can split when
 * another recognition channel delivers earlier speech after the request. Up to
 * `concurrency` segments are translated at once, so one slow answer does not
 * hold back the speech after it.
 */
export function createDialogTranslationQueue(
  deps: DialogTranslationDependencies
) {
  const contextSize = deps.contextSize ?? DIALOG_TRANSLATION_CONTEXT_SIZE
  const concurrency = Math.max(
    1,
    Math.floor(deps.concurrency ?? DIALOG_TRANSLATION_CONCURRENCY)
  )
  const timeoutMs = deps.timeoutMs ?? DIALOG_TRANSLATION_TIMEOUT_MS
  let pending: PendingSegment[] = []
  let retries: DialogSegment[] = []
  let active = new Set<DialogSegment>()
  let controller = new AbortController()
  let workers = new Set<Promise<void>>()
  let draining: Promise<void> | undefined

  const skip = (segment: DialogSegment) => {
    deps.onSkipped?.(segment)
    deps.onUpdate(segment.id, { translationState: 'interrupted' })
  }

  const hasWork = () => pending.length > 0 || retries.length > 0

  /** The next segment to translate; speech that waited too long is skipped */
  const takeNext = (): DialogSegment | undefined => {
    for (;;) {
      const live = pending.shift()
      if (!live) return retries.shift()
      if (Date.now() - live.queuedAtMs > DIALOG_TRANSLATION_MAX_WAIT_MS) {
        skip(live.segment)
        continue
      }
      return live.segment
    }
  }

  const work = async (signal: AbortSignal, own: Set<DialogSegment>) => {
    while (!signal.aborted) {
      const segment = takeNext()
      if (!segment) return
      const targetLanguage = deps.targetLanguage().trim()
      if (!targetLanguage) {
        deps.onUpdate(segment.id, { translationState: 'idle' })
        continue
      }
      own.add(segment)
      try {
        const translation = await translateWithinDeadline(
          deps.translate,
          {
            text: segment.text,
            targetLanguage,
            context: earlierLines(deps.getSegments(), segment, contextSize),
            signal,
          },
          timeoutMs
        )
        if (signal.aborted) return
        if (!translation.trim()) throw new Error('Dialog translation is empty')
        deps.onUpdate(segment.id, {
          translationState: 'complete',
          translation: translation.trim(),
        })
      } catch (error) {
        if (signal.aborted) return
        deps.onFailure?.([segment], error)
        deps.onUpdate(segment.id, { translationState: 'failed' })
      } finally {
        own.delete(segment)
      }
    }
  }

  const ensureRunning = () => {
    const signal = controller.signal
    const own = workers
    while (own.size < concurrency && hasWork()) {
      const worker: Promise<void> = work(signal, active).finally(() => {
        own.delete(worker)
        if (!signal.aborted && hasWork()) ensureRunning()
      })
      own.add(worker)
    }
  }

  const clear = () => {
    controller.abort()
    controller = new AbortController()
    pending = []
    retries = []
    active = new Set()
    workers = new Set()
    draining = undefined
  }

  const idle = async (signal = controller.signal) => {
    while (workers.size > 0 && !signal.aborted) await Promise.all([...workers])
  }

  const canTranslate = (segment: DialogSegment) =>
    segment.side === 'remote' &&
    segment.isFinal &&
    Boolean(deps.targetLanguage().trim())

  return {
    enqueue(segment: DialogSegment) {
      if (!canTranslate(segment)) return
      deps.onUpdate(segment.id, { translationState: 'pending' })
      pending.push({ segment, queuedAtMs: Date.now() })
      if (pending.length > DIALOG_TRANSLATION_MAX_PENDING)
        skip(pending.shift()!.segment)
      ensureRunning()
    },
    retry(segment: DialogSegment) {
      if (!canTranslate(segment)) return
      if (
        retries.some((item) => item.id === segment.id) ||
        pending.some((item) => item.segment.id === segment.id) ||
        [...active].some((item) => item.id === segment.id)
      )
        return
      deps.onUpdate(segment.id, { translationState: 'pending' })
      retries.push(segment)
      ensureRunning()
    },
    clear,
    idle: () => idle(),
    drain() {
      if (draining) return draining
      if (workers.size === 0) return Promise.resolve()

      const signal = controller.signal
      let timer: ReturnType<typeof setTimeout>
      const deadline = new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          if (!signal.aborted) {
            const unfinished = [
              ...active,
              ...pending.map(({ segment }) => segment),
              ...retries,
            ]
            clear()
            unfinished.forEach(skip)
          }
          resolve()
        }, DIALOG_TRANSLATION_DRAIN_MS)
      })
      const current = Promise.race([idle(signal), deadline]).finally(() => {
        clearTimeout(timer)
        if (draining === current) draining = undefined
      })
      draining = current
      return current
    },
  }
}
