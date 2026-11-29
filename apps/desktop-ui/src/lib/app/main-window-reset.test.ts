import { describe, expect, it, vi } from 'vitest'

import { createMainWindowReset } from './main-window-reset'

describe('createMainWindowReset', () => {
  it('closes the menus and opens the start page', async () => {
    const calls: string[] = []
    const reset = createMainWindowReset({
      closeAllModals: vi.fn(() => calls.push('close')),
      openStartPage: vi.fn(async () => {
        calls.push('start')
      }),
    })

    await reset.reset()

    expect(calls).toEqual(['close', 'start'])
  })
})

it('keeps a hidden active dictation mounted', async () => {
  const closeAllModals = vi.fn()
  const openStartPage = vi.fn()
  await createMainWindowReset({
    closeAllModals,
    openStartPage,
    hasActiveInput: () => true,
  }).reset()
  expect(closeAllModals).not.toHaveBeenCalled()
  expect(openStartPage).not.toHaveBeenCalled()
})
