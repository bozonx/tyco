import { nextTick, reactive } from 'vue'
import { describe, expect, it } from 'vitest'

import { normalizeTranslationConfig } from './translation-config'
import {
  createTranslationSettingsModel,
  formatTranslationGlossary,
  parseTranslationGlossary,
} from './translation-settings-model'

function setup() {
  const state = reactive({
    config: normalizeTranslationConfig({ provider: 'deepl' }),
  })
  const deps = {
    getConfig: () => state.config,
    setConfig: (config: typeof state.config) => {
      state.config = config
    },
  }
  return { state, deps, model: createTranslationSettingsModel(deps) }
}

describe('translation glossary', () => {
  it('preserves protected terms and equals signs in replacements while ignoring incomplete lines', () => {
    const entries = parseTranslationGlossary(
      ' !TyCo \n cat = gato \n equation = a=b\ninvalid\n = missing\nmissing =\n!\n'
    )
    expect(entries).toEqual([
      { term: 'TyCo', translation: 'TyCo' },
      { term: 'cat', translation: 'gato' },
      { term: 'equation', translation: 'a=b' },
    ])
    expect(
      parseTranslationGlossary(formatTranslationGlossary(entries))
    ).toEqual(entries)
  })

  it('reads per-language translations with or without a default one', () => {
    const entries = parseTranslationGlossary(
      [
        'workspace = espacio de trabajo; RU: рабочее пространство; pt_br: espaço',
        'board = ru: доска',
        'TyCo = TyCo; ru: ТайКо',
        'note = a; b',
        'empty = ru: ',
      ].join('\n')
    )
    expect(entries).toEqual([
      {
        term: 'workspace',
        translation: 'espacio de trabajo',
        translations: { ru: 'рабочее пространство', 'pt-BR': 'espaço' },
      },
      { term: 'board', translation: '', translations: { ru: 'доска' } },
      { term: 'TyCo', translation: 'TyCo', translations: { ru: 'ТайКо' } },
      { term: 'note', translation: 'a; b' },
      { term: 'empty', translation: 'ru:' },
    ])
    expect(formatTranslationGlossary(entries)).toBe(
      [
        'workspace = espacio de trabajo; ru: рабочее пространство; pt-BR: espaço',
        'board = ru: доска',
        'TyCo = TyCo; ru: ТайКо',
        'note = a; b',
        'empty = ru:',
      ].join('\n')
    )
    expect(
      parseTranslationGlossary(formatTranslationGlossary(entries))
    ).toEqual(entries)
  })

  it('parses acronym default translations and multi-part language translations without distortion', () => {
    const entries = parseTranslationGlossary(
      'API = API: интерфейс\nterm = x; ru: a; b'
    )
    expect(entries).toEqual([
      { term: 'API', translation: 'API: интерфейс' },
      { term: 'term', translation: 'x', translations: { ru: 'a; b' } },
    ])
    expect(formatTranslationGlossary(entries)).toBe(
      'API = API: интерфейс\nterm = x; ru: a; b'
    )
  })
})

describe('translation settings model', () => {
  it('normalizes edits and derives rules and glossary', () => {
    const { model, state } = setup()
    model.updateProvider('google')
    expect(state.config.provider).toBe('google')
    model.updateQualityGate('always')
    expect(model.usesTranslationRules.value).toBe(false)
    model.updateGlossary('!TyCo')
    expect(model.glossaryText.value).toBe('!TyCo')
    model.updateProvider('llm')
    expect(model.usesTranslationRules.value).toBe(true)
  })

  it('keeps the typed glossary text until it is committed', async () => {
    const { model, state } = setup()
    model.updateGlossary('workspace = workspace')
    model.updateGlossary('workspace = workspaces\nunfinished')
    await nextTick()
    expect(model.glossaryText.value).toBe('workspace = workspaces\nunfinished')
    expect(state.config.glossary).toEqual([
      { term: 'workspace', translation: 'workspaces' },
    ])
    model.commitGlossary()
    expect(model.glossaryText.value).toBe('workspace = workspaces\nunfinished')
  })

  it('shows a glossary changed elsewhere', async () => {
    const { model, state } = setup()
    model.updateGlossary('cat = gato')
    state.config = {
      ...state.config,
      glossary: [{ term: 'X', translation: 'X' }],
    }
    await nextTick()
    expect(model.glossaryText.value).toBe('!X')
  })

  it('updates whether the voice command is enabled', () => {
    const { model, state } = setup()
    expect(state.config.isVoiceCommandEnabled).toBe(true)

    model.updateVoiceCommand(false)
    expect(state.config.isVoiceCommandEnabled).toBe(false)

    model.updateVoiceCommand(true)
    expect(state.config.isVoiceCommandEnabled).toBe(true)
  })
})
