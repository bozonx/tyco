import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import { StateEffect } from '@codemirror/state'
import {
  Decoration,
  EditorView,
  ViewPlugin,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view'

import type { WordRange } from './context-menu'
import {
  isSpellcheckWord,
  type SpellcheckLanguage,
} from './spellcheck-language'
import { createSpellcheckClient } from './spellcheck-client'

const refresh = StateEffect.define<DecorationSet>()
const misspelled = Decoration.mark({ class: 'tyco-misspelled' })
const ignoredNodes = new Set([
  'CodeBlock',
  'FencedCode',
  'InlineCode',
  'URL',
  'Autolink',
  'HTMLBlock',
  'HTMLTag',
  'Comment',
  'LinkReference',
])

function visibleWords(
  view: EditorView,
  language: SpellcheckLanguage
): WordRange[] {
  const words: WordRange[] = []
  for (const { from, to } of view.visibleRanges) {
    const tree = ensureSyntaxTree(view.state, to, 20)
    if (!tree) continue
    const text = view.state.sliceDoc(from, to)
    for (const match of text.matchAll(
      /(?:[a-z][\w+.-]*:\/\/|www\.)[^\s<>]+|[\w.+-]+@[\w.-]+\.[a-z]{2,}|[\p{L}\p{M}\p{N}_]+(?:[-’'][\p{L}\p{M}\p{N}_]+)*/giu
    )) {
      const word = match[0].normalize('NFC')
      if (!isSpellcheckWord(word, language)) continue
      const start = from + match.index
      const end = start + match[0].length
      let node = tree.resolveInner(start, 1)
      let ignored = ignoredNodes.has(node.name)
      while (!ignored && node.parent) {
        node = node.parent
        ignored = ignoredNodes.has(node.name)
      }
      if (!ignored) words.push({ from: start, to: end, text: word })
    }
  }
  return words
}

export function createEditorSpellcheck(onError: () => void) {
  let language: SpellcheckLanguage | undefined
  let accepted = new Set<string>()
  let ignored = new Set<string>()
  let worker: ReturnType<typeof createSpellcheckClient> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let revision = 0
  let failed = false
  let checking = false
  let ranges: WordRange[] = []

  function stopWorker() {
    worker?.close()
    worker = undefined
  }

  async function request(
    words: string[],
    suggest = false
  ): Promise<string[] | undefined> {
    if (!language || failed) return undefined
    let requestedWorker = worker
    try {
      worker ??= createSpellcheckClient(language)
      requestedWorker = worker
      return await (suggest ? worker.suggest(words[0]!) : worker.check(words))
    } catch {
      if (failed || worker !== requestedWorker) return undefined
      failed = true
      stopWorker()
      onError()
      return undefined
    }
  }

  function schedule(view: EditorView) {
    clearTimeout(timer)
    if (!language || failed || checking || !view.state.doc.length) return
    timer = setTimeout(async () => {
      if (!language || view.composing) return
      const currentRevision = revision
      const words = visibleWords(view, language).filter(
        (word) =>
          !accepted.has(word.text.toLowerCase()) &&
          !ignored.has(word.text.toLowerCase())
      )
      const unique = [...new Set(words.map((word) => word.text))]
      const incorrect = new Set<string>()
      checking = true
      try {
        for (let start = 0; start < unique.length; start += 256) {
          const result = await request(unique.slice(start, start + 256))
          if (!result || currentRevision !== revision) return
          for (const word of result) incorrect.add(word)
        }
        ranges = words.filter((word) => incorrect.has(word.text))
        view.dispatch({
          effects: refresh.of(
            Decoration.set(
              ranges.map(({ from, to }) => misspelled.range(from, to)),
              true
            )
          ),
        })
      } finally {
        checking = false
        if (revision !== currentRevision) schedule(view)
      }
    }, 250)
  }

  const extension = ViewPlugin.fromClass(
    class {
      decorations = Decoration.none

      constructor(view: EditorView) {
        schedule(view)
      }

      update(update: ViewUpdate) {
        if (
          update.docChanged ||
          update.viewportChanged ||
          syntaxTree(update.startState) !== syntaxTree(update.state)
        ) {
          revision += 1
          ranges = []
          this.decorations = Decoration.none
          schedule(update.view)
        }
        for (const transaction of update.transactions) {
          for (const effect of transaction.effects) {
            if (effect.is(refresh)) this.decorations = effect.value
          }
        }
      }

      destroy() {
        revision += 1
        language = undefined
        clearTimeout(timer)
        stopWorker()
      }
    },
    { decorations: (plugin) => plugin.decorations }
  )

  function recheck(view: EditorView) {
    ranges = []
    revision += 1
    view.dispatch({ effects: refresh.of(Decoration.none) })
    schedule(view)
  }

  return {
    extensions: [
      extension,
      EditorView.domEventHandlers({
        compositionend: (_event, view) => schedule(view),
      }),
      EditorView.baseTheme({
        '.tyco-misspelled': {
          textDecoration: 'underline wavy var(--color-error)',
          textUnderlineOffset: '0.18em',
        },
      }),
    ],
    configure(
      view: EditorView,
      nextLanguage: SpellcheckLanguage | undefined,
      words: string[]
    ) {
      if (language !== nextLanguage) {
        language = nextLanguage
        ignored = new Set()
        failed = false
        stopWorker()
      }
      accepted = new Set(words)
      recheck(view)
    },
    ignore(view: EditorView, word: string) {
      ignored.add(word.toLowerCase())
      recheck(view)
    },
    misspellingAt: (pos: number) =>
      ranges.find(({ from, to }) => from <= pos && pos < to),
    suggestions: async (word: string) => (await request([word], true)) ?? [],
  }
}
