import { describe, expect, it, vi } from 'vitest'
import { createQuickInsert } from './quick-insert'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function setup() {
  const deps = {
    correct: vi.fn(async (text: string) => text + '.'),
    cancelCorrection: vi.fn(),
    saveOutput: vi.fn(async (_text: string) => {}),
    insert: vi.fn(async (_text: string) => {}),
    openStep: vi.fn(),
    setPending: vi.fn(),
    clearPending: vi.fn(),
    reportError: vi.fn(),
  }
  return { deps, model: createQuickInsert(deps) }
}

describe('quick correction and insertion', () => {
  it('corrects even short text and inserts the result once', async () => {
    const { deps, model } = setup()
    await model.start('hi')
    expect(deps.correct).toHaveBeenCalledWith('hi')
    expect(deps.saveOutput).toHaveBeenCalledWith('hi.')
    expect(deps.insert).toHaveBeenCalledExactlyOnceWith('hi.')
    expect(deps.clearPending).toHaveBeenCalledOnce()
  })

  it('ignores empty input', async () => {
    const { deps, model } = setup()
    await model.start('  ')
    expect(deps.setPending).not.toHaveBeenCalled()
    expect(deps.correct).not.toHaveBeenCalled()
  })

  it('blocks duplicate submissions and late results after cancellation', async () => {
    const { deps, model } = setup()
    const correction = deferred<string>()
    deps.correct.mockReturnValue(correction.promise)
    const pending = model.start('Original')
    await model.start('Duplicate')
    model.cancel()
    correction.resolve('Late result')
    await pending
    expect(deps.correct).toHaveBeenCalledOnce()
    expect(deps.cancelCorrection).toHaveBeenCalledOnce()
    expect(deps.insert).not.toHaveBeenCalled()
    expect(deps.reportError).not.toHaveBeenCalled()
  })

  it('does not send a submission cancelled during its source write', async () => {
    const { deps } = setup()
    const history = deferred<string>()
    const saveSource = vi.fn(() => history.promise)
    const saveSourceFailure = vi.fn()
    const model = createQuickInsert({ ...deps, saveSource, saveSourceFailure })
    const pending = model.start('Original')
    // the request does not wait for the history
    expect(deps.correct).toHaveBeenCalledOnce()
    model.cancel()
    history.resolve('source-id')
    await pending
    expect(deps.cancelCorrection).toHaveBeenCalledOnce()
    expect(deps.insert).not.toHaveBeenCalled()
    expect(saveSourceFailure).toHaveBeenCalledWith('source-id', {
      kind: 'cancelled',
    })
  })

  it.each([
    ['First paragraph.\n\nSecond paragraph.', 'First paragraph.'],
    ['The port is 1234.', 'The port is 1235.'],
    ['# Title\nParagrph.', 'Title\nParagraph.'],
    ['Run `git pull`.', 'Run `git push`.'],
    ['Не удаляйте резервную копию.', 'Удаляйте резервную копию.'],
    ['Code:\n    return value', 'Code:\nreturn value'],
  ])(
    'blocks a destructive correction of %s before inserting',
    async (text, result) => {
      const { deps, model } = setup()
      deps.correct.mockResolvedValue(result)
      await model.start(text)
      expect(deps.insert).not.toHaveBeenCalled()
      expect(deps.openStep).toHaveBeenCalledWith({
        text: result,
        oldText: text,
        isCorrectionUnchanged: false,
      })
      expect(deps.reportError).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'unsafe_correction' })
      )
    }
  )

  it('inserts punctuation after a URL and preserves surrounding whitespace', async () => {
    const { deps, model } = setup()
    deps.correct.mockResolvedValue('Visit https://example.org.')
    await model.start('  Visit https://example.org\n')
    expect(deps.insert).toHaveBeenCalledWith('  Visit https://example.org.\n')
  })

  it('inserts without waiting for the source write', async () => {
    const { deps } = setup()
    const history = deferred<string | null>()
    const saveSourceResult = vi.fn(async () => {})
    const model = createQuickInsert({
      ...deps,
      saveSource: () => history.promise,
      saveSourceResult,
    })
    const pending = model.start('Original')
    await vi.waitFor(() =>
      expect(deps.insert).toHaveBeenCalledWith('Original.')
    )
    expect(saveSourceResult).not.toHaveBeenCalled()
    history.resolve('source-id')
    await pending
    expect(saveSourceResult).toHaveBeenCalledWith('source-id', 'Original.')
  })

  it('inserts without waiting for the history write', async () => {
    const { deps, model } = setup()
    deps.saveOutput.mockReturnValue(new Promise<void>(() => {}))
    await model.start('Original')
    expect(deps.insert).toHaveBeenCalledExactlyOnceWith('Original.')
    expect(deps.saveOutput).toHaveBeenCalledWith('Original.')
  })

  it('keeps a newer pending operation intact when an older one finishes', async () => {
    const { deps, model } = setup()
    const old = deferred<string>()
    const current = deferred<string>()
    deps.correct
      .mockReturnValueOnce(old.promise)
      .mockReturnValueOnce(current.promise)
    const first = model.start('First')
    await vi.waitFor(() => expect(deps.correct).toHaveBeenCalledWith('First'))
    model.cancel()
    const second = model.start('Second')
    deps.clearPending.mockClear()
    old.resolve('Stale')
    await first
    expect(deps.clearPending).not.toHaveBeenCalled()
    current.resolve('Second.')
    await second
    expect(deps.insert).toHaveBeenCalledExactlyOnceWith('Second.')
  })

  it('reports failures, never inserts a fallback, and permits retry', async () => {
    const { deps, model } = setup()
    deps.correct.mockRejectedValueOnce(new Error('Unavailable'))
    await model.start('Original')
    expect(deps.reportError).toHaveBeenCalledOnce()
    expect(deps.insert).not.toHaveBeenCalled()
    await model.start('Original')
    expect(deps.insert).toHaveBeenCalledOnce()
  })

  it('rejects empty corrections', async () => {
    const { deps, model } = setup()
    deps.correct.mockResolvedValue(' ')
    await model.start('Original')
    expect(deps.insert).not.toHaveBeenCalled()
    expect(deps.reportError).toHaveBeenCalledOnce()
  })

  it('uses custom correct function when provided', async () => {
    const { deps, model } = setup()
    const custom = vi.fn(async (t: string) => `${t}!`)
    await model.start('test', custom)
    expect(custom).toHaveBeenCalledWith('test')
    expect(deps.correct).not.toHaveBeenCalled()
    expect(deps.insert).toHaveBeenCalledWith('test!')
  })

  it('supports insertDirect without calling correction', async () => {
    const { deps, model } = setup()
    await model.insertDirect('Direct text')
    expect(deps.setPending).toHaveBeenCalledWith(expect.any(Function), {
      direct: true,
    })
    expect(deps.correct).not.toHaveBeenCalled()
    expect(deps.saveOutput).toHaveBeenCalledWith('Direct text')
    expect(deps.insert).toHaveBeenCalledWith('Direct text')
  })

  it('opens the actions step with corrected text and diff on next', async () => {
    const { deps, model } = setup()
    const custom = vi.fn(async (_t: string) => 'Fixed live text')
    await model.next('Raw live text', custom)
    expect(deps.setPending).toHaveBeenCalledWith(expect.any(Function), {
      allowBufferedIntent: true,
    })
    expect(custom).toHaveBeenCalledWith('Raw live text')
    expect(deps.clearPending).toHaveBeenCalledOnce()
    expect(deps.openStep).toHaveBeenCalledWith({
      text: 'Fixed live text',
      oldText: 'Raw live text',
      isCorrectionUnchanged: false,
    })
    expect(deps.insert).not.toHaveBeenCalled()
  })

  it('executes buffered intent instead of opening the actions step when buffered during next', async () => {
    const { deps } = setup()
    const executeBufferedIntent = vi.fn().mockResolvedValue(true)
    const model = createQuickInsert({
      ...deps,
      consumeBufferedIntent: () => 'insert',
      executeBufferedIntent,
    })
    await model.next('Raw live text', async () => 'Raw live text.')
    expect(executeBufferedIntent).toHaveBeenCalledWith(
      'insert',
      'Raw live text.',
      'Raw live text'
    )
    expect(deps.openStep).not.toHaveBeenCalled()
  })

  it('marks isCorrectionUnchanged when next correction equals input', async () => {
    const { deps, model } = setup()
    const custom = vi.fn(async (t: string) => t)
    await model.next('Clean text', custom)
    expect(deps.openStep).toHaveBeenCalledWith({
      text: 'Clean text',
      oldText: '',
      isCorrectionUnchanged: true,
    })
  })

  it('does not open the actions step if next is cancelled while waiting', async () => {
    const { deps, model } = setup()
    const correction = deferred<string>()
    const pending = model.next('Raw text', () => correction.promise)
    model.cancel()
    correction.resolve('Late result')
    await pending
    expect(deps.cancelCorrection).toHaveBeenCalledOnce()
    expect(deps.openStep).not.toHaveBeenCalled()
  })

  it('opens the actions step with the typed text when next correction fails', async () => {
    const { deps, model } = setup()
    const failure = new Error('Offline')
    await model.next('Raw text', async () => {
      throw failure
    })
    expect(deps.reportError).toHaveBeenCalledExactlyOnceWith(failure)
    expect(deps.clearPending).toHaveBeenCalledOnce()
    expect(deps.openStep).toHaveBeenCalledExactlyOnceWith({
      text: 'Raw text',
      oldText: '',
      isCorrectionUnchanged: false,
    })
  })

  it('does not open the fallback step when next is cancelled before it fails', async () => {
    const { deps, model } = setup()
    let fail: ((error: unknown) => void) | undefined
    const pending = model.next(
      'Raw text',
      () => new Promise<string>((_resolve, reject) => (fail = reject))
    )
    await vi.waitFor(() => expect(fail).toBeDefined())
    model.cancel()
    fail!(new Error('Aborted'))
    await pending
    expect(deps.reportError).not.toHaveBeenCalled()
    expect(deps.openStep).not.toHaveBeenCalled()
  })
})

describe('quick insertion history', () => {
  function setupWithHistory() {
    const { deps } = setup()
    const historyDeps = {
      ...deps,
      saveSource: vi.fn(async (_text: string) => 'source-1' as string | null),
      saveSourceResult: vi.fn(
        async (_id: string | null, _result: string) => {}
      ),
      saveSourceFailure: vi.fn(async () => {}),
      describeError: (error: unknown) => `described: ${String(error)}`,
      reportHistoryError: vi.fn(),
    }
    return { deps: historyDeps, model: createQuickInsert(historyDeps) }
  }

  it('saves the typed text before the correction is requested', async () => {
    const { deps, model } = setupWithHistory()
    deps.correct.mockImplementationOnce(async () => {
      expect(deps.saveSource).toHaveBeenCalledWith('Typed text')
      return 'Typed text.'
    })
    await model.start('Typed text')
    expect(deps.saveSourceResult).toHaveBeenCalledWith(
      'source-1',
      'Typed text.'
    )
    expect(deps.insert).toHaveBeenCalledWith('Typed text.')
  })

  it('keeps the typed text in the history when the correction fails', async () => {
    const { deps, model } = setupWithHistory()
    deps.correct.mockRejectedValueOnce(new Error('Offline'))
    await model.start('Typed text')
    expect(deps.saveSource).toHaveBeenCalledWith('Typed text')
    expect(deps.saveSourceResult).not.toHaveBeenCalled()
    expect(deps.reportError).toHaveBeenCalledOnce()
  })

  it('records why the correction produced nothing', async () => {
    const { deps, model } = setupWithHistory()
    deps.correct.mockRejectedValueOnce(new Error('Offline'))
    await model.start('Typed text')
    expect(deps.saveSourceFailure).toHaveBeenCalledWith('source-1', {
      kind: 'error',
      message: 'described: Error: Offline',
    })
  })

  it('records a cancelled correction as cancelled', async () => {
    const { deps, model } = setupWithHistory()
    const correction = deferred<string>()
    const pending = model.next('Raw text', () => correction.promise)
    await vi.waitFor(() => expect(deps.saveSource).toHaveBeenCalled())
    model.cancel()
    correction.resolve('Late result')
    await pending
    expect(deps.saveSourceFailure).toHaveBeenCalledWith('source-1', {
      kind: 'cancelled',
    })
  })

  it('records an unchanged correction as its result and keeps it if insertion fails', async () => {
    const { deps, model } = setupWithHistory()
    deps.correct.mockResolvedValueOnce('Clean text')
    deps.insert.mockRejectedValueOnce(new Error('Target closed'))
    await model.start('Clean text')
    expect(deps.saveSourceResult).toHaveBeenCalledWith('source-1', 'Clean text')
    expect(deps.saveSourceFailure).not.toHaveBeenCalled()
    expect(deps.saveOutput).not.toHaveBeenCalled()
    expect(deps.reportError).toHaveBeenCalledOnce()
  })

  it('records an unchanged correction for the actions step as its result', async () => {
    const { deps, model } = setupWithHistory()
    deps.correct.mockResolvedValueOnce('Clean text')
    await model.next('Clean text')
    expect(deps.saveSourceResult).toHaveBeenCalledWith('source-1', 'Clean text')
    expect(deps.saveSourceFailure).not.toHaveBeenCalled()
  })

  it('goes on with the submission when the history cannot be written', async () => {
    const { deps, model } = setupWithHistory()
    const failure = new Error('Disk full')
    deps.saveSource.mockRejectedValueOnce(failure)
    await model.start('Typed text')
    expect(deps.reportHistoryError).toHaveBeenCalledExactlyOnceWith(failure)
    expect(deps.reportError).not.toHaveBeenCalled()
    expect(deps.saveSourceResult).toHaveBeenCalledWith(null, 'Typed text.')
    expect(deps.insert).toHaveBeenCalledWith('Typed text.')
  })

  it('saves the typed text before next opens the actions step', async () => {
    const { deps, model } = setupWithHistory()
    await model.next('Typed text', async () => {
      throw new Error('Offline')
    })
    expect(deps.saveSource).toHaveBeenCalledWith('Typed text')
    expect(deps.openStep).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Typed text' })
    )
  })
})

describe('quick insertion disposal', () => {
  it('blocks insertion even when disposal happens during a source write', async () => {
    const { deps, model } = setup()
    const history = deferred<string | null>()
    const withSource = createQuickInsert({
      ...deps,
      saveSource: vi.fn(() => history.promise),
    })
    const pending = withSource.start('Original')
    withSource.dispose()
    withSource.dispose()
    history.resolve('source')
    await pending
    await withSource.start('Another')
    void model
    expect(deps.cancelCorrection).toHaveBeenCalledOnce()
    expect(deps.insert).not.toHaveBeenCalled()
    expect(deps.reportError).not.toHaveBeenCalled()
  })

  it('inserts even when the history cannot be written', async () => {
    const { deps, model } = setup()
    deps.saveOutput.mockRejectedValue(new Error('disk full'))
    await model.start('Original')
    expect(deps.insert).toHaveBeenCalledExactlyOnceWith('Original.')
    expect(deps.reportError).not.toHaveBeenCalled()
  })

  it('stays silent when the correction was aborted elsewhere', async () => {
    const { deps } = setup()
    const aborted = new Error('aborted')
    deps.correct.mockRejectedValue(aborted)
    const model = createQuickInsert({
      ...deps,
      isAborted: (error) => error === aborted,
    })
    await model.start('Original')
    expect(deps.reportError).not.toHaveBeenCalled()
    expect(deps.insert).not.toHaveBeenCalled()
  })
})
