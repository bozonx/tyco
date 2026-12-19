import type { MainWindowConfig } from '@tyco/shared'
import { describe, expect, it, vi } from 'vitest'

import { APP_ROUTES } from '../navigation/routes'
import {
  MAIN_PAGE_STORAGE_KEY,
  type MainPage,
  type StartPageDependencies,
  createStartPage,
  mainPageOfRoute,
  startPageConfigOfOption,
  startPageOptionId,
  startPageOptions,
} from './start-page'

function setup(overrides: Partial<StartPageDependencies> = {}) {
  const map = new Map<string, string>()
  const storage = {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
  }
  let config: MainWindowConfig = { startPage: 'last', startProfileId: '' }
  let current: MainPage | null = { path: APP_ROUTES.EDITOR.path }
  const navigate = vi.fn(async (page: MainPage) => {
    current = page
  })
  const startPage = createStartPage({
    storage: () => storage,
    getConfig: () => config,
    isDialogEnabled: () => true,
    isInDevelopment: () => true,
    hasProfile: (id) => id === 'p1',
    currentPage: () => current,
    navigate,
    ...overrides,
  })
  return {
    startPage,
    navigate,
    map,
    configure: (next: Partial<MainWindowConfig>) => {
      config = { ...config, ...next }
    },
  }
}

describe('start page', () => {
  it('reads the main page of a route', () => {
    expect(mainPageOfRoute('/chat', { profile: 'p1' })).toEqual({
      path: '/chat',
      profileId: 'p1',
    })
    expect(mainPageOfRoute('/editor', { profile: 'p1' })).toEqual({
      path: '/editor',
    })
    expect(mainPageOfRoute('/voice', {})).toBeNull()
  })

  it('returns to the page the window was left on', async () => {
    const { startPage, navigate } = setup()
    startPage.remember({ path: APP_ROUTES.CHAT.path, profileId: 'p1' })
    await startPage.open()
    expect(navigate).toHaveBeenCalledWith({ path: '/chat', profileId: 'p1' })
    navigate.mockClear()
    await startPage.open()
    expect(navigate).not.toHaveBeenCalled()
  })

  it('opens the editor without a kept page or with a broken one', () => {
    expect(setup().startPage.resolve()).toEqual({ path: '/editor' })
    const broken = setup()
    broken.map.set(MAIN_PAGE_STORAGE_KEY, '{not json')
    expect(broken.startPage.resolve()).toEqual({ path: '/editor' })
  })

  it('keeps the current page when browser storage is blocked', () => {
    const { startPage } = setup({
      storage: () => {
        throw new Error('Storage unavailable')
      },
    })
    expect(startPage.resolve()).toEqual({ path: '/editor' })
    startPage.remember({ path: '/history' })
    expect(startPage.resolve()).toEqual({ path: '/history' })
  })

  it('restores a stored page and writes only in the last page mode', () => {
    const { startPage, configure, map } = setup()
    const storedPage = JSON.stringify({ path: '/history' })
    map.set(MAIN_PAGE_STORAGE_KEY, storedPage)
    expect(startPage.resolve()).toEqual({ path: '/history' })
    configure({ startPage: 'editor' })
    startPage.remember({ path: '/dialog' })
    expect(map.get(MAIN_PAGE_STORAGE_KEY)).toBe(storedPage)
    configure({ startPage: 'last' })
    expect(startPage.resolve()).toEqual({ path: '/dialog' })
  })

  it('opens the page the settings name', () => {
    const { startPage, configure } = setup()
    startPage.remember({ path: APP_ROUTES.HISTORY.path })
    configure({ startPage: 'dialog' })
    expect(startPage.resolve()).toEqual({ path: '/dialog' })
    configure({ startPage: 'chat' })
    expect(startPage.resolve()).toEqual({ path: '/chat' })
    configure({ startProfileId: 'p1' })
    expect(startPage.resolve()).toEqual({ path: '/chat', profileId: 'p1' })
    configure({ startPage: 'editor' })
    expect(startPage.resolve()).toEqual({ path: '/editor' })
  })

  it('falls back to the editor for a page that is not available', () => {
    const hidden = setup({
      isDialogEnabled: () => false,
      isInDevelopment: () => false,
    })
    hidden.configure({ startPage: 'dialog' })
    expect(hidden.startPage.resolve()).toEqual({ path: '/editor' })
    hidden.configure({ startPage: 'chat' })
    expect(hidden.startPage.resolve()).toEqual({ path: '/chat' })
    hidden.configure({ startProfileId: 'p1' })
    expect(hidden.startPage.resolve()).toEqual({ path: '/editor' })

    const { startPage, configure } = setup()
    configure({ startPage: 'chat', startProfileId: 'gone' })
    expect(startPage.resolve()).toEqual({ path: '/editor' })
  })

  it('trusts a profile while the profiles are not read yet', () => {
    const { startPage, configure } = setup({ hasProfile: () => undefined })
    configure({ startPage: 'chat', startProfileId: 'p2' })
    expect(startPage.resolve()).toEqual({ path: '/chat', profileId: 'p2' })
  })
})

describe('start page options', () => {
  const labels = {
    last: 'Last',
    editor: 'Editor',
    chat: 'Ask AI',
    dialog: 'Dialog',
  }
  const profiles = [{ id: 'p1', name: 'Writer' }]

  it('lists the pages the main window shows', () => {
    const options = startPageOptions({
      config: { startPage: 'last', startProfileId: '' },
      labels,
      isDialogEnabled: true,
      isInDevelopment: true,
      profiles,
    })
    expect(options.map((option) => option.id)).toEqual([
      'last',
      'editor',
      'dialog',
      'chat',
      'chat:p1',
    ])
  })

  it('omits development pages even when one is configured', () => {
    const options = startPageOptions({
      config: { startPage: 'dialog', startProfileId: '' },
      labels,
      isDialogEnabled: false,
      isInDevelopment: false,
      profiles,
    })
    expect(options.map((option) => option.id)).toEqual([
      'last',
      'editor',
      'chat',
    ])
  })

  it('maps an option to the config and back', () => {
    for (const id of ['last', 'editor', 'chat', 'dialog', 'chat:p1'])
      expect(startPageOptionId(startPageConfigOfOption(id))).toBe(id)
    expect(startPageConfigOfOption('nope')).toEqual({
      startPage: 'last',
      startProfileId: '',
    })
  })
})
