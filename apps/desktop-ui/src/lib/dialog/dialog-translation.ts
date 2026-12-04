import type { DialogSegment, DialogSide } from './dialog-transcript'

/** How many earlier lines of the dialog the translation sees as context */
export const DIALOG_TRANSLATION_CONTEXT_SIZE = 6
const DIALOG_TRANSLATION_MAX_PENDING = 12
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
  request: DialogTranslationRequest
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
    request.signal.removeEventListener('abort', forwardAbort)
    signal.removeEventListener('abort', onAbort)
  }
}

/**
 * Each result belongs to one stable speech segment. Turns can split when
 * another recognition channel delivers earlier speech after the request.
 */
export function createDialogTranslationQueue(
  deps: DialogTranslationDependencies
) {
  const contextSize = deps.contextSize ?? DIALOG_TRANSLATION_CONTEXT_SIZE
  let pending: PendingSegment[] = []
  let retries: DialogSegment[] = []
  let active: DialogSegment | undefined
  let controller = new AbortController()
  let running: Promise<void> | undefined
  let draining: Promise<void> | undefined

  const skip = (segment: DialogSegment) => {
    deps.onSkipped?.(segment)
    deps.onUpdate(segment.id, { translationState: 'interrupted' })
  }

  const run = async (signal: AbortSignal) => {
    while (!signal.aborted && (pending.length > 0 || retries.length > 0)) {
      const live = pending.shift()
      if (
        live &&
        Date.now() - live.queuedAtMs > DIALOG_TRANSLATION_MAX_WAIT_MS
      ) {
        skip(live.segment)
        continue
      }
      const segment = live?.segment ?? retries.shift()!
      const targetLanguage = deps.targetLanguage().trim()
      if (!targetLanguage) {
        deps.onUpdate(segment.id, { translationState: 'idle' })
        continue
      }
      active = segment
      try {
        const translation = await translateWithinDeadline(deps.translate, {
          text: segment.text,
          targetLanguage,
          context: earlierLines(deps.getSegments(), segment, contextSize),
          signal,
        })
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
        if (!signal.aborted) active = undefined
      }
    }
  }

  const ensureRunning = () => {
    if (running) return
    const signal = controller.signal
    const current = run(signal).finally(() => {
      if (running !== current) return
      running = undefined
      if (pending.length > 0 || retries.length > 0) ensureRunning()
    })
    running = current
  }

  const clear = () => {
    controller.abort()
    controller = new AbortController()
    pending = []
    retries = []
    active = undefined
    running = undefined
    draining = undefined
  }

  const idle = async (signal = controller.signal) => {
    while (running && !signal.aborted) await running
  }

  return {
    enqueue(segment: DialogSegment) {
      if (
        segment.side !== 'remote' ||
        !segment.isFinal ||
        !deps.targetLanguage().trim()
      )
        return
      deps.onUpdate(segment.id, { translationState: 'pending' })
      pending.push({ segment, queuedAtMs: Date.now() })
      if (pending.length > DIALOG_TRANSLATION_MAX_PENDING)
        skip(pending.shift()!.segment)
      ensureRunning()
    },
    retry(segment: DialogSegment) {
      if (
        segment.side !== 'remote' ||
        !segment.isFinal ||
        !deps.targetLanguage().trim()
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
      if (!running) return Promise.resolve()

      const signal = controller.signal
      let timer: ReturnType<typeof setTimeout>
      const deadline = new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          if (!signal.aborted) {
            const unfinished = [
              ...(active ? [active] : []),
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
