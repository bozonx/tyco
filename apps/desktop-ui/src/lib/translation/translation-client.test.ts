import { describe, expect, it, vi } from 'vitest'

import {
  createTranslationClient,
  type TranslationClientDependencies,
} from './translation-client'
import { DEFAULT_USER_CONFIG, type TranslationConfig } from '@tyco/shared'

const BILLING_BASE_URL = 'http://localhost:3011/api/v1'

function config(overrides: Partial<TranslationConfig> = {}): TranslationConfig {
  return {
    ...DEFAULT_USER_CONFIG.translation,
    provider: 'llm',
    qualityGate: 'off',
    glossary: [],
    ...overrides,
  }
}

describe('createTranslationClient', () => {
  it('runs exactly two LLM passes when quality repair is always enabled', async () => {
    const runLlm = vi
      .fn()
      .mockResolvedValueOnce('Привет.')
      .mockResolvedValueOnce('Здравствуйте.')
    const client = createTranslationClient({
      getConfig: () => config({ qualityGate: 'always' }),
      keys: { get: vi.fn() },
      transport: { fetch: vi.fn(), openSocket: vi.fn() },
      runLlm,
    })

    const result = await client.translate('Hello.', { targetLanguage: 'ru' })

    expect(runLlm).toHaveBeenCalledTimes(2)
    expect(runLlm.mock.calls[1]?.[0].messages[0]?.content).toContain(
      'Review it once and fix any translation errors you find.'
    )
    expect(result.text).toBe('Здравствуйте.')
    expect(result.quality.repaired).toBe(true)
  })

  it('adds the correction prompt only to the always-on correction pass', async () => {
    const runLlm = vi
      .fn()
      .mockResolvedValueOnce('Привет.')
      .mockResolvedValueOnce('Здравствуйте.')
    const client = createTranslationClient({
      getConfig: () => config({ qualityGate: 'always' }),
      keys: { get: vi.fn() },
      transport: { fetch: vi.fn(), openSocket: vi.fn() },
      runLlm,
    })

    await client.translate('Hello.', {
      targetLanguage: 'ru',
      qualityGateRules: 'Use formal tone.',
    })

    expect(runLlm.mock.calls[0]?.[0].system).not.toContain('Use formal tone.')
    expect(runLlm.mock.calls[1]?.[0].system).toContain('Use formal tone.')
  })

  it('routes Google Translate through Billing and protects placeholders', async () => {
    const send = vi.fn((_url: URL | RequestInfo, _init?: RequestInit) =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            translations: ['Привет __TYCO_PROTECTED_0__'],
            detectedSourceLanguage: 'en',
            provider: 'google_translate',
            model: 'nmt',
            usage: { characters: 26 },
          })
        )
      )
    )
    const client = createTranslationClient({
      getConfig: () => config({ provider: 'google' }),
      getBillingBaseUrl: () => BILLING_BASE_URL,
      keys: { get: () => Promise.resolve('tyco-secret:llm.billing') },
      transport: { fetch: send, openSocket: vi.fn() },
      runLlm: vi.fn(),
    })

    const result = await client.translate('Hello {{name}}', {
      targetLanguage: 'ru-RU',
    })

    expect(result.text).toBe('Привет {{name}}')
    expect(result.provider).toBe('google_translate')
    expect(result.model).toBe('nmt')
    expect(result.detectedSourceLanguage).toBe('en')
    expect(send).toHaveBeenCalledOnce()
    const [url, init] = send.mock.calls[0]!
    expect(url).toBe(`${BILLING_BASE_URL}/translate`)
    expect(init?.headers).toEqual({
      'Content-Type': 'application/json',
      Authorization: 'Bearer tyco-secret:llm.billing',
      'X-Billing-Byok-Mode': 'auto',
    })
    expect(JSON.parse(String(init?.body))).toEqual({
      model: 'google_translate/nmt',
      texts: ['Hello __TYCO_PROTECTED_0__'],
      targetLanguage: 'ru',
      format: 'text',
    })
  })

  it('routes DeepL through Billing and passes explicit sourceLanguage', async () => {
    const send = vi.fn((_url: URL | RequestInfo, _init?: RequestInit) =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            translations: ['Hola'],
            detectedSourceLanguage: 'en',
            provider: 'deepl',
            model: 'quality_optimized',
            usage: { characters: 5 },
          })
        )
      )
    )
    const client = createTranslationClient({
      getConfig: () => config({ provider: 'deepl' }),
      getBillingBaseUrl: () => `${BILLING_BASE_URL}/`,
      keys: { get: () => Promise.resolve('tyco-secret:llm.billing') },
      transport: { fetch: send, openSocket: vi.fn() },
      runLlm: vi.fn(),
    })

    const result = await client.translate('Hello', {
      sourceLanguage: 'en-US',
      targetLanguage: 'es-ES',
    })

    expect(result.text).toBe('Hola')
    expect(result.provider).toBe('deepl')
    expect(result.model).toBe('quality_optimized')
    const [url, init] = send.mock.calls[0]!
    expect(url).toBe(`${BILLING_BASE_URL}/translate`)
    expect(JSON.parse(String(init?.body))).toEqual({
      model: 'deepl/quality_optimized',
      texts: ['Hello'],
      sourceLanguage: 'en',
      targetLanguage: 'es-ES',
      format: 'text',
    })
  })

  it('maps Billing error responses to typed LLM and AI errors', async () => {
    const cases: Array<{ status: number; body: string; expectedKind: string }> =
      [
        {
          status: 402,
          body: JSON.stringify({ code: 'INSUFFICIENT_CREDITS' }),
          expectedKind: 'insufficient_credits',
        },
        {
          status: 403,
          body: JSON.stringify({ code: 'ENTITLEMENT_DENIED' }),
          expectedKind: 'entitlement_denied',
        },
        {
          status: 401,
          body: JSON.stringify({ code: 'INVALID_API_KEY' }),
          expectedKind: 'auth',
        },
        {
          status: 429,
          body: JSON.stringify({ code: 'PROVIDER_RATE_LIMITED' }),
          expectedKind: 'rate_limit',
        },
        {
          status: 503,
          body: JSON.stringify({ code: 'PROVIDER_FAILED' }),
          expectedKind: 'provider_unavailable',
        },
      ]

    for (const testCase of cases) {
      const client = createTranslationClient({
        getConfig: () => config({ provider: 'deepl' }),
        getBillingBaseUrl: () => BILLING_BASE_URL,
        keys: { get: () => Promise.resolve('tyco-secret:llm.billing') },
        transport: {
          fetch: vi.fn(
            async () => new Response(testCase.body, { status: testCase.status })
          ),
          openSocket: vi.fn(),
        },
        runLlm: vi.fn(),
      })

      await expect(
        client.translate('Hello', { targetLanguage: 'ru' })
      ).rejects.toMatchObject({ kind: testCase.expectedKind })
    }
  })

  it('fails with config error when billing base URL is missing', async () => {
    const fetch = vi.fn()
    const client = createTranslationClient({
      getConfig: () => config({ provider: 'deepl' }),
      getBillingBaseUrl: () => undefined,
      keys: { get: () => Promise.resolve('tyco-secret:llm.billing') },
      transport: { fetch, openSocket: vi.fn() },
      runLlm: vi.fn(),
    })

    await expect(
      client.translate('Hello', { targetLanguage: 'ru' })
    ).rejects.toMatchObject({ kind: 'config' })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('maps a thrown key provider error to auth AiError', async () => {
    const fetch = vi.fn()
    const client = createTranslationClient({
      getConfig: () => config({ provider: 'deepl' }),
      getBillingBaseUrl: () => BILLING_BASE_URL,
      keys: {
        get: () =>
          Promise.reject(
            new Error('No API key configured for provider "billing"')
          ),
      },
      transport: { fetch, openSocket: vi.fn() },
      runLlm: vi.fn(),
    })

    await expect(
      client.translate('Hello', { targetLanguage: 'ru' })
    ).rejects.toMatchObject({ kind: 'auth', status: 401 })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('uses getBillingMtModel when provided', async () => {
    const send = vi.fn((_url: URL | RequestInfo, _init?: RequestInit) =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            translations: ['Привет'],
            provider: 'deepl',
            model: 'latency_optimized',
            usage: { characters: 5 },
          })
        )
      )
    )
    const client = createTranslationClient({
      getConfig: () => config({ provider: 'deepl' }),
      getBillingBaseUrl: () => BILLING_BASE_URL,
      getBillingMtModel: () => 'deepl/latency_optimized',
      keys: { get: () => Promise.resolve('tyco-secret:llm.billing') },
      transport: { fetch: send, openSocket: vi.fn() },
      runLlm: vi.fn(),
    })

    const result = await client.translate('Hello', { targetLanguage: 'ru' })

    expect(result.model).toBe('latency_optimized')
    expect(JSON.parse(String(send.mock.calls[0]?.[1]?.body))).toMatchObject({
      model: 'deepl/latency_optimized',
    })
  })

  it('sends long machine translations as separate provider requests', async () => {
    const send = vi.fn((_url: URL | RequestInfo, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { texts: string[] }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            translations: body.texts,
            provider: 'google_translate',
            model: 'nmt',
            usage: { characters: 10 },
          })
        )
      )
    })
    const client = createTranslationClient({
      getConfig: () => config({ provider: 'google' }),
      getBillingBaseUrl: () => BILLING_BASE_URL,
      keys: { get: () => Promise.resolve('secret') },
      transport: { fetch: send, openSocket: vi.fn() },
      runLlm: vi.fn(),
    })
    const source = `${'word '.repeat(1_000)}\n${'more '.repeat(1_000)}`

    const result = await client.translate(source, { targetLanguage: 'ru' })

    expect(result.text).toBe(source)
    expect(send.mock.calls.length).toBeGreaterThan(1)
    for (const [, init] of send.mock.calls) {
      const body = JSON.parse(String(init?.body)) as { texts: string[] }
      expect(body.texts).toHaveLength(1)
      expect(body.texts[0]!.length).toBeLessThanOrEqual(4_500)
    }
  })

  it('gives the LLM the glossary translation into the target language only', async () => {
    const runLlm = vi.fn().mockResolvedValue('Translated __TYCO_PROTECTED_0__.')
    const client = createTranslationClient({
      getConfig: () =>
        config({
          glossary: [
            {
              term: 'workspace',
              translation: '',
              translations: { ru: 'рабочее пространство', es: 'espacio' },
            },
            { term: 'board', translation: '', translations: { ru: 'доска' } },
            { term: 'TyCo', translation: 'TyCo' },
          ],
        }),
      keys: { get: vi.fn() },
      transport: { fetch: vi.fn(), openSocket: vi.fn() },
      runLlm,
    })
    const source = 'The TyCo workspace board.'

    await client.translate(source, { targetLanguage: 'es-AR' })
    await client.translate(source, { targetLanguage: 'ru-RU' })

    const spanish = runLlm.mock.calls[0]?.[0].system as string
    expect(spanish).toContain('- workspace: espacio')
    expect(spanish).toContain('- TyCo: keep exactly as written')
    expect(spanish).not.toContain('board')
    expect(spanish).not.toContain('рабочее')
    const russian = runLlm.mock.calls[1]?.[0].system as string
    expect(russian).toContain('- workspace: рабочее пространство')
    expect(russian).toContain('- board: доска')
  })

  it('rejects an empty LLM result', async () => {
    const client = createTranslationClient({
      getConfig: () => config(),
      keys: { get: vi.fn() },
      transport: { fetch: vi.fn(), openSocket: vi.fn() },
      runLlm: vi.fn().mockResolvedValue(''),
    })

    await expect(
      client.translate('Hello.', { targetLanguage: 'ru' })
    ).rejects.toMatchObject({ kind: 'invalid_output' })
  })

  it('rejects an LLM result returned after cancellation', async () => {
    const controller = new AbortController()
    const client = createTranslationClient({
      getConfig: () => config(),
      keys: { get: vi.fn() },
      transport: { fetch: vi.fn(), openSocket: vi.fn() },
      runLlm: vi.fn().mockImplementation(() => {
        controller.abort()
        return Promise.resolve('')
      }),
    })

    await expect(
      client.translate('Hello.', {
        targetLanguage: 'ru',
        signal: controller.signal,
      })
    ).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('captures and returns the LLM provider and model when reported', async () => {
    const runLlm = vi.fn((_prompt, _signal, options) => {
      options?.onModel?.({ provider: 'openai', model: 'gpt-4o-mini' })
      return Promise.resolve('Привет.')
    })
    const client = createTranslationClient({
      getConfig: () => config(),
      keys: { get: vi.fn() },
      transport: { fetch: vi.fn(), openSocket: vi.fn() },
      runLlm,
    })

    const result = await client.translate('Hello.', { targetLanguage: 'ru' })

    expect(result.text).toBe('Привет.')
    expect(result.provider).toBe('openai')
    expect(result.model).toBe('gpt-4o-mini')
  })

  it('keeps the breaks between the pieces of a long text', async () => {
    const runLlm = vi
      .fn()
      .mockResolvedValueOnce('First part.')
      .mockResolvedValueOnce('Second part.')
    const client = createTranslationClient({
      getConfig: () => config(),
      keys: { get: vi.fn() },
      transport: { fetch: vi.fn(), openSocket: vi.fn() },
      runLlm,
    })

    const result = await client.translate(
      `${'a'.repeat(30_000)}\n\n${'b'.repeat(30_000)}`,
      { targetLanguage: 'ru' }
    )

    expect(runLlm).toHaveBeenCalledTimes(2)
    expect(result.text).toBe('First part.\n\nSecond part.')
  })
})

it('splits translation against the smallest context and output budget', async () => {
  const runLlm = vi.fn().mockResolvedValue('Translated.')
  const client = createTranslationClient({
    getConfig: () => config(),
    getLlmLimits: () => ({ contextWindowTokens: 4096, maxOutputTokens: 1024 }),
    keys: { get: vi.fn() },
    transport: { fetch: vi.fn(), openSocket: vi.fn() },
    runLlm,
  })
  await client.translate('source '.repeat(200), { targetLanguage: 'ru' })
  expect(runLlm.mock.calls.length).toBeGreaterThan(1)
  expect(
    runLlm.mock.calls.every(
      ([prompt]) => prompt.messages[0].content.length < 1500
    )
  ).toBe(true)
})

describe('LLM translation of protected text', () => {
  const setup = (runLlm: TranslationClientDependencies['runLlm']) =>
    createTranslationClient({
      getConfig: () => config(),
      keys: { get: vi.fn() },
      transport: { fetch: vi.fn(), openSocket: vi.fn() },
      runLlm,
    })

  it('keeps links out of the model and puts them back', async () => {
    const runLlm = vi.fn().mockResolvedValue('Смотри __TYCO_PROTECTED_0__')
    const result = await setup(runLlm).translate('See https://example.com/a', {
      targetLanguage: 'ru',
    })

    expect(runLlm.mock.calls[0]?.[0].messages[0]?.content).not.toContain(
      'https://example.com/a'
    )
    expect(result.text).toBe('Смотри https://example.com/a')
  })

  it('asks once more after corrupted protection, never with the plain chunk', async () => {
    const runLlm = vi.fn().mockResolvedValue('Смотри ссылку')
    await expect(
      setup(runLlm).translate('See https://example.com/a', {
        targetLanguage: 'ru',
      })
    ).rejects.toThrow('protected token')
    expect(runLlm).toHaveBeenCalledTimes(2)
    for (const [prompt] of runLlm.mock.calls) {
      const user = prompt.messages[0]?.content as string
      expect(user).toContain('__TYCO_PROTECTED_0__')
      expect(user).not.toContain('example.com')
    }
  })

  it('keeps the second answer when the first one broke a protected token', async () => {
    const runLlm = vi
      .fn()
      .mockResolvedValueOnce('Смотри ссылку')
      .mockResolvedValueOnce('Смотри __TYCO_PROTECTED_0__')
    const result = await setup(runLlm).translate('See https://example.com/a', {
      targetLanguage: 'ru',
    })
    expect(result.text).toBe('Смотри https://example.com/a')
  })

  it('gives a later chunk the end of the previous one for context', async () => {
    const runLlm = vi.fn().mockResolvedValue('Перевод.')
    await setup(runLlm).translate(
      `${'a'.repeat(30_000)} tail-of-first\n\n${'b'.repeat(30_000)}`,
      { targetLanguage: 'ru' }
    )

    const first = runLlm.mock.calls[0]?.[0].messages[0]?.content as string
    const second = runLlm.mock.calls[1]?.[0].messages[0]?.content as string
    expect(first).not.toContain('preceding_text')
    expect(second).toContain('preceding_text')
    expect(second).toContain('tail-of-first')
  })
})

it('sends a machine translator plain text, not HTML', async () => {
  const send = vi.fn((_url: URL | RequestInfo, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { texts: string[] }
    return Promise.resolve(
      new Response(
        JSON.stringify({
          translations: body.texts,
          provider: 'google_translate',
          model: 'nmt',
          usage: { characters: body.texts[0]?.length ?? 0 },
        })
      )
    )
  })
  const client = createTranslationClient({
    getConfig: () => config({ provider: 'google' }),
    getBillingBaseUrl: () => BILLING_BASE_URL,
    keys: { get: () => Promise.resolve('secret') },
    transport: { fetch: send, openSocket: vi.fn() },
    runLlm: vi.fn(),
  })

  const result = await client.translate('One\nTwo & three', {
    targetLanguage: 'ru',
  })

  expect(JSON.parse(String(send.mock.calls[0]?.[1]?.body)).format).toBe('text')
  expect(result.text).toBe('One\nTwo & three')
})

it('sends a machine translator the pieces between protected tokens after it broke one', async () => {
  const send = vi.fn(
    async (_url: URL | RequestInfo, _init?: RequestInit) =>
      new Response(
        JSON.stringify({
          translations: ['Corrupted completely'],
          provider: 'google_translate',
          model: 'nmt',
          usage: { characters: 20 },
        })
      )
  )
  const client = createTranslationClient({
    getConfig: () => config({ provider: 'google' }),
    getBillingBaseUrl: () => BILLING_BASE_URL,
    keys: { get: () => Promise.resolve('secret') },
    transport: { fetch: send, openSocket: vi.fn() },
    runLlm: vi.fn(),
  })
  const result = await client.translate('Hello https://example.com', {
    targetLanguage: 'ru',
  })
  expect(result.text).toBe('Corrupted completely https://example.com')
  expect(send).toHaveBeenCalledTimes(2)
  const bodies = send.mock.calls.map(
    ([, init]) => JSON.parse(String(init?.body)) as { texts: string[] }
  )
  expect(bodies[1]?.texts).toEqual(['Hello '])
  expect(JSON.stringify(bodies)).not.toContain('example.com')
})

it('batches protected-token fallback pieces at 128 items per request', async () => {
  const send = vi.fn(async (_url: URL | RequestInfo, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { texts: string[] }
    if (
      body.texts.length === 1 &&
      body.texts[0]!.includes('__TYCO_PROTECTED_')
    ) {
      return new Response(
        JSON.stringify({
          translations: ['Corrupted'],
          provider: 'google_translate',
          model: 'nmt',
          usage: { characters: 9 },
        })
      )
    }
    return new Response(
      JSON.stringify({
        translations: body.texts.map((text) => `[${text.trim()}]`),
        provider: 'google_translate',
        model: 'nmt',
        usage: { characters: 10 },
      })
    )
  })
  const client = createTranslationClient({
    getConfig: () => config({ provider: 'google' }),
    getBillingBaseUrl: () => BILLING_BASE_URL,
    keys: { get: () => Promise.resolve('secret') },
    transport: { fetch: send, openSocket: vi.fn() },
    runLlm: vi.fn(),
  })

  const source = Array.from(
    { length: 130 },
    (_, i) => `word${i} https://e.co/${i}`
  ).join(' ')
  const result = await client.translate(source, { targetLanguage: 'ru' })

  expect(result.text).toContain('[word0]')
  expect(result.text).toContain('[word129]')
  expect(send.mock.calls.length).toBe(3)
  const batchSizes = send.mock.calls.map(
    ([, init]) =>
      (JSON.parse(String(init?.body)) as { texts: string[] }).texts.length
  )
  expect(batchSizes).toEqual([1, 128, 2])
})

it('keeps the first translation when the review removes a URL', async () => {
  const runLlm = vi
    .fn()
    .mockResolvedValueOnce('См. __TYCO_PROTECTED_0__')
    .mockResolvedValueOnce('См. документацию.')
  const client = createTranslationClient({
    getConfig: () => config({ qualityGate: 'always' }),
    keys: { get: vi.fn() },
    transport: { fetch: vi.fn(), openSocket: vi.fn() },
    runLlm,
  })
  const result = await client.translate('See https://example.org', {
    targetLanguage: 'ru',
  })
  expect(result.text).toBe('См. https://example.org')
  expect(result.quality.repairFailed).toBe(true)
})

it('uses the provider target for a glossary rule when the requested tag has none', async () => {
  const runLlm = vi.fn().mockResolvedValue('Workspace')
  const client = createTranslationClient({
    getConfig: () =>
      config({
        provider: 'deepl',
        qualityGate: 'always',
        glossary: [
          {
            term: 'пространство',
            translation: '',
            translations: { 'en-US': 'workspace' },
          },
        ],
      }),
    getBillingBaseUrl: () => BILLING_BASE_URL,
    keys: { get: async () => 'fake' },
    transport: {
      fetch: async () =>
        Response.json({
          translations: ['Space'],
          provider: 'deepl',
          model: 'quality_optimized',
          usage: { characters: 12 },
        }),
      openSocket: vi.fn(),
    },
    runLlm,
  })

  await client.translate('пространство', { targetLanguage: 'en' })
  expect(runLlm.mock.calls[0][0].system).toContain('workspace')
})

it('rejects an explicitly identical machine language pair before sending a request', async () => {
  const fetch = vi.fn()
  const client = createTranslationClient({
    getConfig: () => config({ provider: 'google' }),
    getBillingBaseUrl: () => BILLING_BASE_URL,
    keys: { get: async () => 'fake' },
    transport: { fetch, openSocket: vi.fn() },
    runLlm: vi.fn(),
  })

  await expect(
    client.translate('Hello.', {
      sourceLanguage: 'en-US',
      targetLanguage: 'en',
    })
  ).rejects.toThrow('The source and target languages are the same')
  expect(fetch).not.toHaveBeenCalled()
})

it('keeps the first translation when the review instructions exceed the context budget', async () => {
  const runLlm = vi.fn().mockResolvedValue('Привет.')
  const client = createTranslationClient({
    getConfig: () => config({ qualityGate: 'always' }),
    getLlmLimits: () => ({ contextWindowTokens: 4096, maxOutputTokens: 512 }),
    keys: { get: vi.fn() },
    transport: { fetch: vi.fn(), openSocket: vi.fn() },
    runLlm,
  })

  const result = await client.translate('Hello.', {
    targetLanguage: 'ru',
    qualityGateRules: 'Use a formal tone. '.repeat(1000),
  })

  expect(result.text).toBe('Привет.')
  expect(result.quality.repairFailed).toBe(true)
  expect(runLlm).toHaveBeenCalledOnce()
})

it('reviews the original machine translation pairs when line counts differ', async () => {
  const firstSource = 'First topic. '.repeat(39) + 'Here'
  const secondSource = 'Second topic. '.repeat(30).trim()
  const firstResult = 'Первая тема.'
  const secondResult = 'Вторая тема.\nПодробности.'
  const fetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
    const { texts } = JSON.parse(String(init?.body)) as { texts: string[] }
    return Response.json({
      translations: [
        texts[0]!.startsWith('First') ? firstResult : secondResult,
      ],
      provider: 'google_translate',
      model: 'nmt',
      usage: { characters: texts[0]!.length },
    })
  })
  const runLlm = vi
    .fn()
    .mockResolvedValueOnce(firstResult)
    .mockResolvedValueOnce(secondResult)
  const client = createTranslationClient({
    getConfig: () => config({ provider: 'google', qualityGate: 'always' }),
    getBillingBaseUrl: () => BILLING_BASE_URL,
    getLlmLimits: () => ({ contextWindowTokens: 8192, maxOutputTokens: 512 }),
    keys: { get: async () => 'fake' },
    transport: { fetch, openSocket: vi.fn() },
    runLlm,
  })
  const result = await client.translate(`${firstSource}\n${secondSource}`, {
    targetLanguage: 'ru',
  })

  expect(fetch).toHaveBeenCalledTimes(2)
  expect(runLlm).toHaveBeenCalledTimes(2)
  const firstPrompt = runLlm.mock.calls[0][0].messages[0].content
  expect(firstPrompt).toContain(firstSource)
  expect(firstPrompt).toContain(firstResult)
  expect(firstPrompt).not.toContain('Second topic')
  const secondPrompt = runLlm.mock.calls[1][0].messages[0].content
  expect(secondPrompt).toContain(secondSource)
  expect(secondPrompt).toContain(secondResult)
  expect(result.text).toBe(`${firstResult}\n${secondResult}`)
})
