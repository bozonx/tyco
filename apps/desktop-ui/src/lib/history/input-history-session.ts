import type {
  EditorHistoryEntry,
  EditorHistoryInstruction,
  EditorHistoryOperation,
  EditorHistoryOrigin,
} from '@tyco/shared'

/**
 * How often unfinished input reaches the history: a crash loses at most this
 * much of it. Dictated text cannot be repeated the same way, so it is short
 */
export const INPUT_HISTORY_INTERVAL_MS = 5_000

export interface InputHistoryClaim {
  id?: string
  finish: (saved: boolean) => void
}

interface InputRecord {
  id?: string
  text: string
  /**
   * The text before the latest run of deletions: what clearing the input char
   * by char restores. Empty while the record only deleted from its baseline
   */
  peakText: string
  kind: EditorHistoryEntry['kind']
  operation?: EditorHistoryOperation
  instruction?: EditorHistoryInstruction
  savedId: string | null
  savedText: string
  savedKind?: EditorHistoryEntry['kind']
  savedOperation?: EditorHistoryOperation
  savedInstruction?: EditorHistoryInstruction
  /** The user dropped the input on purpose */
  isCancelled: boolean
  savedIsCancelled: boolean
  ended: boolean
}

const sameInstruction = (
  a?: EditorHistoryInstruction,
  b?: EditorHistoryInstruction
) => a?.text === b?.text && a?.inputKind === b?.inputKind

/**
 * Keeps failed records until they are saved, independently of input lifetime.
 *
 * Intentional: this is the only place user input is kept outside the input
 * itself. With the history turned off `save` stores nothing, and the input is
 * not kept anywhere else either, on disk or in memory: the user chose not to
 * keep it. Do not add a parallel draft store or a recall of the last input
 */
export function createInputHistorySession(deps: {
  save: (entry: EditorHistoryEntry) => Promise<string | null>
  /** Where the input is typed or dictated, for the history filter */
  origin?: EditorHistoryOrigin
  /** Default instruction carried by drafts and completed entries in this session */
  instruction?: EditorHistoryInstruction
  reportError: (error: unknown) => void
  onDrained?: () => void
}) {
  /**
   * A record of the input that starts out showing `baseline`: a text already
   * kept elsewhere (sent, fed to the AI, or put in from outside), which is not
   * saved again until the user changes it
   */
  const createRecord = (baseline = ''): InputRecord => ({
    text: baseline,
    peakText: '',
    kind: 'draft',
    instruction: deps.instruction,
    savedId: null,
    savedText: baseline,
    ...(baseline && {
      savedKind: 'draft' as const,
      savedInstruction: deps.instruction,
    }),
    isCancelled: false,
    savedIsCancelled: false,
    ended: false,
  })
  let current = createRecord()
  const records = new Set<InputRecord>()
  let pending = Promise.resolve<string | null>(null)
  let timer: ReturnType<typeof setTimeout> | undefined
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  let retryDelayMs = 1000
  let disposed = false
  let stopped = false
  let pendingClaims = 0
  // one toast for a run of failed writes, not one for each retry
  let isFailureReported = false
  const reportFailure = (error: unknown) => {
    if (isFailureReported) return
    isFailureReported = true
    deps.reportError(error)
  }
  const notifyDrained = () => {
    if (disposed && records.size === 0 && pendingClaims === 0)
      deps.onDrained?.()
  }

  const stopTimer = () => {
    clearTimeout(timer)
    timer = undefined
  }
  const isDirty = (record: InputRecord) =>
    Boolean(record.text.trim()) &&
    (record.text !== record.savedText ||
      record.kind !== record.savedKind ||
      record.operation !== record.savedOperation ||
      record.isCancelled !== record.savedIsCancelled ||
      !sameInstruction(record.instruction, record.savedInstruction))

  const write = () => {
    const target = current
    const snapshots = [...records].map((record) => ({
      record,
      text: record.text,
      kind: record.kind,
      operation: record.operation,
      instruction: record.instruction,
      isCancelled: record.isCancelled,
    }))
    const next = pending
      .catch(() => null)
      .then(async () => {
        const failures: unknown[] = []
        for (const {
          record,
          text,
          kind,
          operation,
          instruction,
          isCancelled,
        } of snapshots) {
          if (
            !text.trim() ||
            (text === record.savedText &&
              kind === record.savedKind &&
              operation === record.savedOperation &&
              isCancelled === record.savedIsCancelled &&
              sameInstruction(instruction, record.savedInstruction))
          )
            continue
          try {
            const id = await deps.save({
              id: record.id,
              text,
              kind,
              operation,
              ...(instruction && { instruction }),
              ...(deps.origin && { origin: deps.origin }),
              ...(isCancelled && { failure: { kind: 'cancelled' as const } }),
            })
            // null is intentional: history is disabled or the record was deleted.
            // Drop the stale id so a subsequent checkpoint or finalization can
            // start a fresh entry instead of targeting a deleted record forever.
            record.id = id ?? undefined
            record.savedId = id
            record.savedText = text
            record.savedKind = kind
            record.savedOperation = operation
            record.savedInstruction = instruction
            record.savedIsCancelled = isCancelled
          } catch (error) {
            failures.push(error)
          }
        }
        for (const record of records) {
          if (record.ended && !isDirty(record)) records.delete(record)
        }
        if (failures.length) {
          if (!stopped && !retryTimer) {
            retryTimer = setTimeout(() => {
              retryTimer = undefined
              void write().catch(reportFailure)
            }, retryDelayMs)
            retryDelayMs = Math.min(retryDelayMs * 2, 30_000)
          }
          throw failures[0]
        }
        clearTimeout(retryTimer)
        retryTimer = undefined
        retryDelayMs = 1000
        isFailureReported = false
        notifyDrained()
        return target.savedId
      })
    pending = next
    return next
  }
  const flush = () => {
    stopTimer()
    return write()
  }
  const checkpoint = () => {
    void flush().catch(reportFailure)
  }
  const update = (text: string) => {
    if (disposed) return
    if (current.ended) current = createRecord()
    const previous = current.text
    current.text = text
    // typing, pasting or replacing starts a new peak; deleting keeps it
    if (text.trim().length >= previous.trim().length) current.peakText = text
    records.add(current)
    // only deleting from a text kept elsewhere is saved when the input ends,
    // not on the timer: holding Backspace leaves no fragments behind
    if (!timer && isDirty(current) && current.peakText.trim())
      timer = setTimeout(checkpoint, INPUT_HISTORY_INTERVAL_MS)
  }
  const complete = (
    text: string,
    kind: 'source' | 'output' | 'transcript',
    operation?: EditorHistoryOperation,
    instruction?: EditorHistoryInstruction
  ) => {
    stopTimer()
    current.text = text
    current.peakText = text
    current.kind = kind
    current.operation = operation
    current.instruction = instruction ?? deps.instruction
    current.isCancelled = false
    current.ended = true
    records.add(current)
    return write()
  }
  const end = () => {
    current.ended = true
    checkpoint()
  }
  /** The user dropped the input on purpose: the record is kept as cancelled */
  const cancel = () => {
    // a text put in from outside and left as it was is no input of the user
    if (
      !current.ended &&
      current.text.trim() &&
      (current.savedId || current.peakText.trim())
    )
      current.isCancelled = true
    end()
  }
  /**
   * Ends the record, and the next one starts from `text`, which the input shows
   * now and which is kept elsewhere: e.g. a text put in from outside
   */
  const startFrom = (text: string) => {
    end()
    current = createRecord(text)
  }
  /**
   * Called when the user deletes the document down to empty (e.g. holding
   * Backspace). Restores the text before the deletions before sealing, so
   * char-by-char deletion does not overwrite the saved draft with a fragment. A
   * record that only deleted from its baseline restores nothing: that text is
   * kept already.
   */
  const handleEmpty = () => {
    if (current.ended) return
    if (current.peakText.trim().length > current.text.trim().length) {
      current.text = current.peakText
    } else if (!current.peakText.trim()) {
      current.text = ''
    }
    end()
  }
  /**
   * Claims the active draft record so a caller (e.g. `saveOutput` or
   * `saveSource`) can promote it in place without leaving a duplicate draft.
   */
  const claim = async (): Promise<InputHistoryClaim> => {
    stopTimer()
    const target = current
    records.delete(target)
    // the input still shows the claimed text: deleting it is no new draft
    current = createRecord(target.text)
    pendingClaims++
    await pending.catch(() => null)
    return {
      id: target.id,
      finish: (saved) => {
        pendingClaims--
        if (saved) {
          notifyDrained()
        } else {
          target.ended = true
          records.add(target)
          checkpoint()
        }
      },
    }
  }
  /** Resolves once any in-flight write has settled. */
  const whenSettled = () => pending.catch(() => null)
  const dispose = () => {
    if (disposed) return
    disposed = true
    end()
  }
  const stop = () => {
    stopped = true
    stopTimer()
    clearTimeout(retryTimer)
    retryTimer = undefined
  }
  return {
    update,
    flush,
    checkpoint,
    complete,
    end,
    handleEmpty,
    claim,
    whenSettled,
    cancel,
    startFrom,
    dispose,
    stop,
  }
}
