import { describe, expect, it } from 'vitest'
import type { EditItem } from '@tyco/plugin-sdk'
import { createPluginTestContext } from '@tyco/plugin-sdk/testing'
import textCase from './index.js'

describe('text case plugin', () => {
  it('only registers enabled operations', async () => {
    const { ctx, mocks } = createPluginTestContext({
      config: { snakeCase: false, sentenceCase: false },
    })
    textCase().init(ctx)
    const items = mocks.registerCaseItems.mock.calls[0]![0] as EditItem[]
    expect(items.some((item) => item.id === 'case-snakeCase')).toBe(false)
    expect(items.some((item) => item.id === 'case-sentenceCase')).toBe(false)
    expect(
      await items
        .find((item) => item.id === 'case-identifierToText')!
        .action('HTTPServer_error')
    ).toBe('Http server error')
  })

  it('allows all case items without a selection and transforms identifiers line by line', async () => {
    const { ctx, mocks } = createPluginTestContext({ config: {} })
    textCase().init(ctx)
    const items = mocks.registerCaseItems.mock.calls[0]![0] as EditItem[]
    const byId = (id: string) => items.find((item) => item.id === id)!
    expect(items.every((item) => item.selectionOnly === undefined)).toBe(true)
    expect(await byId('case-camelCase').action('a b\nc d')).toBe('aB\ncD')
    expect(await byId('case-invertCase').action('aB')).toBe('Ab')
  })
})
