import { shallowRef } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import type { Router } from 'vue-router'
import { configFocus, createAppNavigation } from './navigation'
import { APP_ROUTES } from './routes'

describe('createAppNavigation', () => {
  function setup(profile: unknown) {
    const router = {
      push: vi.fn<Router['push']>().mockResolvedValue(undefined),
      replace: vi.fn<Router['replace']>().mockResolvedValue(undefined),
      currentRoute: shallowRef<{
        path: string
        query: Record<string, unknown>
      }>({ path: APP_ROUTES.CHAT.path, query: { profile } }),
    }
    return { router, navigation: createAppNavigation(router) }
  }
  it('accepts only a nonempty scalar profile query', () => {
    expect(setup('writer').navigation.currentProfileId()).toBe('writer')
    for (const profile of [undefined, null, '', ['writer', 'other']]) {
      expect(setup(profile).navigation.currentProfileId()).toBeNull()
    }
  })
  it('uses the injected router for navigation and current route checks', async () => {
    const { router, navigation } = setup('writer')
    expect(navigation.currentPath()).toBe(APP_ROUTES.CHAT.path)
    expect(navigation.isCurrent(APP_ROUTES.CHAT.path)).toBe(true)
    await navigation.goToConfig('plugins')
    expect(router.push).toHaveBeenLastCalledWith({
      path: APP_ROUTES.CONFIG.path,
      query: { tab: 'plugins' },
    })
    await navigation.goToProfileChat('editor')
    expect(router.push).toHaveBeenLastCalledWith({
      path: APP_ROUTES.CHAT.path,
      query: { profile: 'editor' },
    })
  })
  it('uses a profile as the current chat target only on the chat page', () => {
    const { router, navigation } = setup('writer')
    expect(navigation.currentChatProfileId()).toBe('writer')
    router.currentRoute.value = {
      path: APP_ROUTES.CONFIG.path,
      query: { profile: 'writer' },
    }
    expect(navigation.currentChatProfileId()).toBeNull()
  })
  it('keeps the settings tab in the address only on the settings page', async () => {
    const { router, navigation } = setup('writer')
    await navigation.rememberConfigTab('llm')
    expect(router.replace).not.toHaveBeenCalled()
    router.currentRoute.value = {
      path: APP_ROUTES.CONFIG.path,
      query: { tab: 'general' },
    }
    await navigation.rememberConfigTab('general')
    expect(router.replace).not.toHaveBeenCalled()
    await navigation.rememberConfigTab('llm')
    expect(router.replace).toHaveBeenCalledWith({
      path: APP_ROUTES.CONFIG.path,
      query: { tab: 'llm' },
    })
  })
  it('opens the memory of a profile and forgets the place once used', async () => {
    const { router, navigation } = setup('writer')
    await navigation.goToProfileMemory('writer', 'core.md')
    expect(router.push).toHaveBeenLastCalledWith({
      path: APP_ROUTES.CONFIG.path,
      query: { tab: 'ai-profile:writer', section: 'memory', file: 'core.md' },
    })
    await navigation.goToProfileMemory('writer')
    expect(router.push).toHaveBeenLastCalledWith({
      path: APP_ROUTES.CONFIG.path,
      query: { tab: 'ai-profile:writer', section: 'memory' },
    })

    router.currentRoute.value = {
      path: APP_ROUTES.CONFIG.path,
      query: { tab: 'ai-profile:writer', section: 'memory', file: 'core.md' },
    }
    await navigation.clearConfigFocus()
    expect(router.replace).toHaveBeenLastCalledWith({
      path: APP_ROUTES.CONFIG.path,
      query: { tab: 'ai-profile:writer' },
    })
    router.replace.mockClear()
    router.currentRoute.value = {
      path: APP_ROUTES.CONFIG.path,
      query: { tab: 'ai-profile:writer' },
    }
    await navigation.clearConfigFocus()
    expect(router.replace).not.toHaveBeenCalled()
  })
  it('drops the place of a tab when another tab opens', async () => {
    const { router, navigation } = setup('writer')
    router.currentRoute.value = {
      path: APP_ROUTES.CONFIG.path,
      query: { tab: 'ai-profile:writer', section: 'memory' },
    }
    await navigation.rememberConfigTab('llm')
    expect(router.replace).toHaveBeenCalledWith({
      path: APP_ROUTES.CONFIG.path,
      query: { tab: 'llm' },
    })
  })
})

describe('configFocus', () => {
  it('reads the memory and its file from the query', () => {
    expect(configFocus({ section: 'memory', file: 'core.md' })).toEqual({
      section: 'memory',
      file: 'core.md',
    })
    expect(configFocus({ section: 'memory', file: '' })).toEqual({
      section: 'memory',
    })
    expect(configFocus({ section: 'other', file: 'core.md' })).toBeNull()
    expect(configFocus({})).toBeNull()
  })
})
