import { MAIN_WINDOW_START_PAGES, type MainWindowConfig } from '@tyco/shared'

import { APP_ROUTES, type AppRoutePath } from '../navigation/routes'

/** A page of the main window; a chat of a profile names it */
export interface MainPage {
  path: AppRoutePath
  profileId?: string
}

export const MAIN_PAGE_STORAGE_KEY = 'tyco:main-page'

/** The pages the main window can be left on and opened on again */
const MAIN_PAGE_PATHS: readonly AppRoutePath[] = [
  APP_ROUTES.EDITOR.path,
  APP_ROUTES.HISTORY.path,
  APP_ROUTES.CONFIG.path,
  APP_ROUTES.CHAT.path,
  APP_ROUTES.DIALOG.path,
]

const EDITOR_PAGE: MainPage = { path: APP_ROUTES.EDITOR.path }

/** The main page a route shows, or nothing for a route of another kind */
export function mainPageOfRoute(
  path: string,
  query: Record<string, unknown>
): MainPage | null {
  const page = MAIN_PAGE_PATHS.find((item) => item === path)
  if (!page) return null
  const profileId = query.profile
  return page === APP_ROUTES.CHAT.path &&
    typeof profileId === 'string' &&
    profileId
    ? { path: page, profileId }
    : { path: page }
}

export const isSameMainPage = (a: MainPage | null, b: MainPage | null) =>
  a?.path === b?.path && (a?.profileId ?? '') === (b?.profileId ?? '')

export interface StartPageDependencies {
  /** Where the page is kept between launches; absent outside a window */
  storage: () => Pick<Storage, 'getItem' | 'setItem'> | null | undefined
  getConfig: () => MainWindowConfig
  isDialogEnabled: () => boolean
  /** Profile chats and the dialog require development mode. */
  isInDevelopment: () => boolean
  /** Whether a profile exists; `undefined` while the profiles are not read */
  hasProfile: (profileId: string) => boolean | undefined
  currentPage: () => MainPage | null
  navigate: (page: MainPage) => Promise<void>
}

/**
 * The page the main window opens on when it is shown from the tray or at a
 * start without a mode: the one it was left on, or the one the settings name. A
 * page that is not available now gives the editor.
 */
export function createStartPage(deps: StartPageDependencies) {
  let lastPage: MainPage | null | undefined

  function readLastPage(): MainPage | null {
    try {
      const raw = deps.storage()?.getItem(MAIN_PAGE_STORAGE_KEY)
      if (!raw) return null
      const value: unknown = JSON.parse(raw)
      if (!value || typeof value !== 'object') return null
      const { path, profileId } = value as Record<string, unknown>
      if (typeof path !== 'string') return null
      return mainPageOfRoute(path, { profile: profileId })
    } catch {
      return null
    }
  }

  function isAvailable(page: MainPage): boolean {
    if (page.path === APP_ROUTES.DIALOG.path)
      return deps.isInDevelopment() && deps.isDialogEnabled()
    if (!page.profileId) return true
    return deps.isInDevelopment() && deps.hasProfile(page.profileId) !== false
  }

  function configuredPage(): MainPage | null {
    const { startPage, startProfileId } = deps.getConfig()
    switch (startPage) {
      case 'last':
        if (lastPage === undefined) lastPage = readLastPage()
        return lastPage
      case 'dialog':
        return { path: APP_ROUTES.DIALOG.path }
      case 'chat':
        return startProfileId
          ? { path: APP_ROUTES.CHAT.path, profileId: startProfileId }
          : { path: APP_ROUTES.CHAT.path }
      default:
        return EDITOR_PAGE
    }
  }

  /** The page to open now */
  function resolve(): MainPage {
    const page = configuredPage()
    return page && isAvailable(page) ? page : EDITOR_PAGE
  }

  return {
    resolve,
    /** Opens the start page, unless the window already shows it */
    async open() {
      const page = resolve()
      if (!isSameMainPage(page, deps.currentPage())) await deps.navigate(page)
    },
    /** Keeps the page the main window shows for its next opening */
    remember(page: MainPage | null) {
      if (!page) return
      lastPage = page
      if (deps.getConfig().startPage !== 'last') return
      try {
        deps.storage()?.setItem(MAIN_PAGE_STORAGE_KEY, JSON.stringify(page))
      } catch {
        // a full or blocked storage only forgets the page
      }
    },
  }
}

/** An option of the start page setting; a profile chat is `chat:<profile id>` */
export interface StartPageOption {
  id: string
  name: string
}

const PROFILE_OPTION_PREFIX = 'chat:'

export function startPageOptionId(config: MainWindowConfig): string {
  return config.startPage === 'chat' && config.startProfileId
    ? `${PROFILE_OPTION_PREFIX}${config.startProfileId}`
    : config.startPage
}

export function startPageConfigOfOption(id: string): MainWindowConfig {
  if (id.startsWith(PROFILE_OPTION_PREFIX))
    return {
      startPage: 'chat',
      startProfileId: id.slice(PROFILE_OPTION_PREFIX.length),
    }
  const startPage = MAIN_WINDOW_START_PAGES.find((page) => page === id)
  return { startPage: startPage ?? 'last', startProfileId: '' }
}

/**
 * The pages the main window can start on: those it shows now. The chosen one
 * stays listed while it is unavailable, so the setting still names it
 */
export function startPageOptions(sources: {
  config: MainWindowConfig
  labels: Record<'last' | 'editor' | 'chat' | 'dialog', string>
  isDialogEnabled: boolean
  isInDevelopment: boolean
  profiles: readonly { id: string; name: string }[]
}): StartPageOption[] {
  const { labels } = sources
  const options: StartPageOption[] = [
    { id: 'last', name: labels.last },
    { id: 'editor', name: labels.editor },
  ]
  if (sources.isInDevelopment && sources.isDialogEnabled)
    options.push({ id: 'dialog', name: labels.dialog })
  options.push({ id: 'chat', name: labels.chat })
  if (sources.isInDevelopment) {
    for (const profile of sources.profiles)
      options.push({
        id: `${PROFILE_OPTION_PREFIX}${profile.id}`,
        name: profile.name,
      })
  }
  const selected = startPageOptionId(sources.config)
  if (
    sources.isInDevelopment &&
    !options.some((option) => option.id === selected)
  ) {
    const known = selected.startsWith(PROFILE_OPTION_PREFIX)
      ? sources.profiles.find(
          (profile) =>
            profile.id === selected.slice(PROFILE_OPTION_PREFIX.length)
        )?.name
      : labels[sources.config.startPage]
    options.push({ id: selected, name: known ?? labels.chat })
  }
  return options
}
