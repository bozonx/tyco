import { loadSpellingDictionary } from './spellcheck-dictionary'
import type { SpellcheckLanguage } from './spellcheck-language'

type SpellcheckRequest =
  | { op: 'init'; wasmBase64: string }
  | {
      op: 'load'
      dict: string
      aff: Uint8Array
      dic: Uint8Array
      words: string[]
    }
  | { op: 'check'; dict: string; words: string[] }
  | { op: 'suggest'; dict: string; word: string; limit: number }

interface SpellcheckReply {
  id: number
  result?: unknown
  error?: string
}

export function createSpellcheckClient(language: SpellcheckLanguage) {
  const controller = new AbortController()
  const worker = new Worker(
    new URL(
      '../../../node_modules/@universal-office/spellcheck/worker.js',
      import.meta.url
    ),
    { type: 'module' }
  )
  const pending = new Map<number, (reply: SpellcheckReply) => void>()
  let nextId = 0

  function close() {
    worker.terminate()
    controller.abort()
    for (const [id, resolve] of pending)
      resolve({ id, error: 'Spelling worker closed' })
    pending.clear()
  }

  worker.onerror = close
  worker.onmessageerror = close
  worker.onmessage = ({ data }: MessageEvent<SpellcheckReply>) => {
    pending.get(data.id)?.(data)
    pending.delete(data.id)
  }

  function call(
    request: SpellcheckRequest,
    transfer: Transferable[] = []
  ): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (controller.signal.aborted) {
        reject(new Error('Spelling worker closed'))
        return
      }
      const id = ++nextId
      const deadline = setTimeout(close, 10_000)
      pending.set(id, ({ result, error }) => {
        clearTimeout(deadline)
        if (error) reject(new Error(error))
        else resolve(result)
      })
      try {
        worker.postMessage({ id, ...request }, transfer)
      } catch {
        close()
      }
    })
  }

  const loadDeadline = setTimeout(close, 10_000)
  const ready = Promise.all([
    import('@universal-office/spellcheck').then(({ wasmBase64 }) =>
      call({ op: 'init', wasmBase64 })
    ),
    loadSpellingDictionary(language, controller.signal),
  ])
    .then(([, { aff, dic }]) =>
      call({ op: 'load', dict: language, aff, dic, words: [] }, [
        aff.buffer,
        dic.buffer,
      ])
    )
    .finally(() => clearTimeout(loadDeadline))

  return {
    close,
    async check(words: string[]): Promise<string[]> {
      await ready
      const correct = await call({ op: 'check', dict: language, words })
      if (!Array.isArray(correct) || correct.length !== words.length)
        throw new Error('Unexpected spelling response')
      return words.filter((_, index) => correct[index] === false)
    },
    async suggest(word: string): Promise<string[]> {
      await ready
      const result = await call({
        op: 'suggest',
        dict: language,
        word,
        limit: 5,
      })
      if (
        !Array.isArray(result) ||
        !result.every((item) => typeof item === 'string')
      )
        throw new Error('Unexpected spelling suggestions')
      return result
    },
  }
}
