import {
  DESKTOP_EVENTS,
  desktopSnapshotToView,
  type DesktopListen,
  type DesktopViewState,
} from '@tyco/shared'

import { createCleanupScope } from './cleanup-scope'

import { resolveModeRoute, type AppRoutePath } from '../navigation/routes'

export interface AppBootstrapDependencies {
  onError?: (error: unknown) => void
  addWindowFocusListener?: (handler: () => void) => () => void
  loadDesktopState: () => Promise<DesktopViewState>
  applyViewState: (params: DesktopViewState) => void
  closeAllModals: () => void
  hasActiveInput?: () => boolean
  navigateTo: (path: AppRoutePath) => Promise<void>
  /**
   * Opens the page the main window starts on; a window shown without a mode,
   * from the tray or a start, opens it instead of the empty page
   */
  openStartPage?: () => Promise<void>
  /**
   * Whether this window shows the mode. Both windows get every activation, and
   * a screen opened for the other window's mode would run there unseen: a
   * dictation would take the microphone from the window the user looks at
   */
  ownsMode?: (mode: DesktopViewState['mode']) => boolean
  listen: DesktopListen
  initPlugins: () => void | Promise<void>
}

export function createAppBootstrap(deps: AppBootstrapDependencies) {
  let scope: ReturnType<typeof createCleanupScope> | undefined
  let starting: Promise<void> | undefined
  let lastRevision = -1
  let lastAppliedMode: DesktopViewState['mode'] | undefined
  let lastActivationId: number | undefined

  const applyParams = async (
    params: DesktopViewState,
    options: { forceNavigate?: boolean } = {}
  ) => {
    if (params.revision <= lastRevision) return
    lastRevision = params.revision
    deps.applyViewState(params)

    if (deps.ownsMode && !deps.ownsMode(params.mode)) {
      // the screen stays as it was; at start there is none yet
      if (lastAppliedMode === undefined) {
        lastAppliedMode = null
        await deps.navigateTo(resolveModeRoute(null))
      }
      return
    }

    const shouldNavigate =
      options.forceNavigate ||
      lastAppliedMode === undefined ||
      lastAppliedMode !== params.mode
    const activationChanged = lastActivationId !== params.activationId

    lastAppliedMode = params.mode
    lastActivationId = params.activationId

    if (shouldNavigate || (activationChanged && !deps.hasActiveInput?.())) {
      deps.closeAllModals()
    }
    if (params.mode === null && deps.openStartPage) {
      if (shouldNavigate || activationChanged) await deps.openStartPage()
      return
    }
    if (shouldNavigate) {
      await deps.navigateTo(resolveModeRoute(params.mode))
    }
  }

  const start = (): Promise<void> => {
    if (starting) return starting
    if (scope && !scope.stopped) return Promise.resolve()
    const run = createCleanupScope()
    scope = run
    lastAppliedMode = undefined
    lastActivationId = undefined
    lastRevision = -1
    const work = async () => {
      try {
        await run.listen(
          deps.listen,
          DESKTOP_EVENTS.STATE_CHANGED,
          async (params) => {
            await applyParams(desktopSnapshotToView(params))
          }
        )
        if (run.stopped) return
        const initialParams = await deps.loadDesktopState()
        if (run.stopped) return
        await applyParams(initialParams, { forceNavigate: true })
        if (run.stopped) return
        await deps.initPlugins()
        if (run.stopped) return
        let refreshing = false
        if (deps.addWindowFocusListener)
          run.add(
            deps.addWindowFocusListener(() => {
              if (refreshing || run.stopped) return
              refreshing = true
              void deps
                .loadDesktopState()
                .then(async (params) => {
                  if (!run.stopped) await applyParams(params)
                })
                .catch((error: unknown) => deps.onError?.(error))
                .finally(() => {
                  refreshing = false
                })
            })
          )
      } catch (error) {
        run.stop()
        throw error
      }
    }
    starting = work().finally(() => {
      starting = undefined
    })
    return starting
  }

  const stop = () => scope?.stop()

  return { applyParams, start, stop }
}
