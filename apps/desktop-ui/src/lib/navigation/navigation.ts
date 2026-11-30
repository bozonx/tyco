import type { Router } from 'vue-router'
import { APP_ROUTES, type AppRoutePath } from './routes'

export interface NavigationApi {
  push: (path: AppRoutePath) => Promise<void>
  currentPath: () => AppRoutePath
  currentProfileId: () => string | null
  currentChatProfileId: () => string | null
  isCurrent: (path: AppRoutePath) => boolean
  goToEditor: () => Promise<void>
  goToHistory: () => Promise<void>
  /** Opens the settings, on `tab` when given */
  goToConfig: (tab?: string) => Promise<void>
  /**
   * Opens the settings of a profile on its memory, with `file` open in the
   * editor when given
   */
  goToProfileMemory: (profileId: string, file?: string) => Promise<void>
  /** Keeps the open settings tab in the address; elsewhere does nothing */
  rememberConfigTab: (tab: string) => Promise<void>
  /** Drops from the address the place the settings were opened on */
  clearConfigFocus: () => Promise<void>
  goToChat: () => Promise<void>
  goToProfileChat: (profileId: string) => Promise<void>
  goToDialog: () => Promise<void>
}

/** The query keys of the place the settings open on, see `configFocus` */
export const CONFIG_FOCUS_QUERY = { section: 'section', file: 'file' } as const

/** A place on a settings tab, e.g. the memory of a profile and one of its files */
export interface ConfigFocus {
  section: 'memory'
  file?: string
}

/** The place the settings were asked to open on, from their query */
export function configFocus(
  query: Record<string, unknown>
): ConfigFocus | null {
  if (query[CONFIG_FOCUS_QUERY.section] !== 'memory') return null
  const file = query[CONFIG_FOCUS_QUERY.file]
  return typeof file === 'string' && file
    ? { section: 'memory', file }
    : { section: 'memory' }
}

function withoutFocus(query: Record<string, unknown>) {
  const rest = { ...query }
  for (const key of Object.values(CONFIG_FOCUS_QUERY)) delete rest[key]
  return rest as Record<string, string>
}

export function createAppNavigation(router: {
  push: Router['push']
  replace: Router['replace']
  currentRoute: {
    readonly value: { path: string; query: Record<string, unknown> }
  }
}): NavigationApi {
  const currentProfileId = () => {
    const profile = router.currentRoute.value.query.profile
    return typeof profile === 'string' && profile ? profile : null
  }
  return {
    async push(path: AppRoutePath) {
      await router.push(path)
    },
    currentPath() {
      return router.currentRoute.value.path as AppRoutePath
    },
    currentProfileId,
    currentChatProfileId: () =>
      router.currentRoute.value.path === APP_ROUTES.CHAT.path
        ? currentProfileId()
        : null,
    isCurrent(path: AppRoutePath) {
      return router.currentRoute.value.path === path
    },
    async goToEditor() {
      await router.push(APP_ROUTES.EDITOR.path)
    },
    async goToHistory() {
      await router.push(APP_ROUTES.HISTORY.path)
    },
    async goToConfig(tab?: string) {
      await router.push(
        tab
          ? { path: APP_ROUTES.CONFIG.path, query: { tab } }
          : APP_ROUTES.CONFIG.path
      )
    },
    async goToProfileMemory(profileId: string, file?: string) {
      await router.push({
        path: APP_ROUTES.CONFIG.path,
        query: {
          tab: `ai-profile:${profileId}`,
          [CONFIG_FOCUS_QUERY.section]: 'memory',
          ...(file ? { [CONFIG_FOCUS_QUERY.file]: file } : {}),
        },
      })
    },
    async rememberConfigTab(tab: string) {
      const { path, query } = router.currentRoute.value
      if (path !== APP_ROUTES.CONFIG.path || query.tab === tab) return
      // the place a tab was opened on belongs to that tab
      await router.replace({ path, query: { ...withoutFocus(query), tab } })
    },
    async clearConfigFocus() {
      const { path, query } = router.currentRoute.value
      if (path !== APP_ROUTES.CONFIG.path) return
      if (!Object.values(CONFIG_FOCUS_QUERY).some((key) => key in query)) return
      await router.replace({ path, query: withoutFocus(query) })
    },
    async goToChat() {
      await router.push(APP_ROUTES.CHAT.path)
    },
    async goToDialog() {
      await router.push(APP_ROUTES.DIALOG.path)
    },
    async goToProfileChat(profileId: string) {
      await router.push({
        path: APP_ROUTES.CHAT.path,
        query: { profile: profileId },
      })
    },
  }
}
