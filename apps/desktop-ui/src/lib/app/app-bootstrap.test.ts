import {
  DEFAULT_DESKTOP_VIEW_STATE,
  desktopViewToSnapshot,
  ActivationMode,
  type DesktopViewState,
} from '@tyco/shared'
import { describe, expect, it, vi } from 'vitest'

import { APP_ROUTES } from '../navigation/routes'
import {
  createAppBootstrap,
  type AppBootstrapDependencies,
} from './app-bootstrap'

function createDeps(overrides: Partial<AppBootstrapDependencies> = {}) {
  const listeners = new Map<
    string,
    (payload: unknown) => void | Promise<void>
  >()

  const deps: AppBootstrapDependencies = {
    loadDesktopState: vi.fn(async () => ({
      ...DEFAULT_DESKTOP_VIEW_STATE,
      mode: ActivationMode.EDITOR,
    })),
    applyViewState: vi.fn(),
    closeAllModals: vi.fn(),
    navigateTo: vi.fn(async () => {}),
    listen: vi.fn(
      async (
        event: string,
        handler: (payload: never) => void | Promise<void>
      ) => {
        listeners.set(
          event,
          handler as (payload: unknown) => void | Promise<void>
        )
        return vi.fn()
      }
    ),
    initPlugins: vi.fn(),
    ...overrides,
  }

  return { deps, listeners }
}

describe('app-bootstrap', () => {
  it('applies params and navigates using mode', async () => {
    const { deps } = createDeps()
    const bootstrap = createAppBootstrap(deps)
    const params: DesktopViewState = {
      ...DEFAULT_DESKTOP_VIEW_STATE,
      mode: ActivationMode.TRANSFORMATION,
    }

    await bootstrap.applyParams(params)

    expect(deps.applyViewState).toHaveBeenCalledWith(params)
    expect(deps.closeAllModals).toHaveBeenCalledOnce()
    expect(deps.navigateTo).toHaveBeenCalledWith(APP_ROUTES.TRANSFORMATION.path)
  })

  it('starts runtime listeners and emits init event', async () => {
    const { deps, listeners } = createDeps({
      loadDesktopState: vi.fn(async () => ({
        ...DEFAULT_DESKTOP_VIEW_STATE,
        mode: ActivationMode.QUICK_INPUT,
      })),
    })
    const bootstrap = createAppBootstrap(deps)

    await bootstrap.start()

    expect(deps.initPlugins).toHaveBeenCalledOnce()
    expect(deps.listen).toHaveBeenCalledTimes(1)
    expect(deps.navigateTo).toHaveBeenCalledWith(APP_ROUTES.WRITE.path)
    expect(listeners.size).toBe(1)
  })

  it('does not navigate again when params change without mode change', async () => {
    const { deps, listeners } = createDeps({
      loadDesktopState: vi.fn(async () => ({
        ...DEFAULT_DESKTOP_VIEW_STATE,
        mode: ActivationMode.EDITOR,
      })),
    })
    const bootstrap = createAppBootstrap(deps)

    await bootstrap.start()
    expect(deps.navigateTo).toHaveBeenCalledTimes(1)

    const paramsChangedHandler = listeners.get('app://state-changed')
    expect(paramsChangedHandler).toBeTypeOf('function')

    await paramsChangedHandler?.(
      desktopViewToSnapshot({
        ...DEFAULT_DESKTOP_VIEW_STATE,
        mode: ActivationMode.EDITOR,
        revision: 1,
        userConfig: {
          ...DEFAULT_DESKTOP_VIEW_STATE.userConfig,
          windowInsertion: {
            ...DEFAULT_DESKTOP_VIEW_STATE.userConfig.windowInsertion,
            linux: {
              ...DEFAULT_DESKTOP_VIEW_STATE.userConfig.windowInsertion.linux,
              pasteShortcut: 'Shift+Insert',
            },
          },
        },
      })
    )

    expect(deps.navigateTo).toHaveBeenCalledTimes(1)
  })

  it('navigates when params change with a new mode', async () => {
    const { deps, listeners } = createDeps({
      loadDesktopState: vi.fn(async () => ({
        ...DEFAULT_DESKTOP_VIEW_STATE,
        mode: ActivationMode.EDITOR,
      })),
    })
    const bootstrap = createAppBootstrap(deps)

    await bootstrap.start()

    const paramsChangedHandler = listeners.get('app://state-changed')
    expect(paramsChangedHandler).toBeTypeOf('function')

    await paramsChangedHandler?.(
      desktopViewToSnapshot({
        ...DEFAULT_DESKTOP_VIEW_STATE,
        mode: ActivationMode.QUICK_INPUT,
        revision: 1,
      })
    )

    expect(deps.navigateTo).toHaveBeenNthCalledWith(2, APP_ROUTES.WRITE.path)
  })

  it('closes previous modal operations on a new activation in the same mode', async () => {
    const { deps } = createDeps()
    const bootstrap = createAppBootstrap(deps)
    await bootstrap.applyParams({
      ...DEFAULT_DESKTOP_VIEW_STATE,
      activationId: 1,
    })
    await bootstrap.applyParams({
      ...DEFAULT_DESKTOP_VIEW_STATE,
      activationId: 2,
      revision: 1,
    })
    expect(deps.closeAllModals).toHaveBeenCalledTimes(2)
    expect(deps.navigateTo).toHaveBeenCalledOnce()
    await bootstrap.applyParams({
      ...DEFAULT_DESKTOP_VIEW_STATE,
      activationId: 2,
      revision: 2,
    })
    expect(deps.closeAllModals).toHaveBeenCalledTimes(2)
  })

  it('opens the start page on each showing without a mode', async () => {
    const openStartPage = vi.fn(async () => {})
    const { deps } = createDeps({ openStartPage })
    const bootstrap = createAppBootstrap(deps)
    const shown = (activationId: number, revision: number) =>
      bootstrap.applyParams({
        ...DEFAULT_DESKTOP_VIEW_STATE,
        mode: null,
        activationId,
        revision,
      })
    await shown(1, 0)
    await shown(1, 1)
    await shown(2, 2)
    expect(openStartPage).toHaveBeenCalledTimes(2)
    expect(deps.navigateTo).not.toHaveBeenCalled()
  })

  it('leaves the screen alone for a mode of the other window', async () => {
    const { deps, listeners } = createDeps({
      ownsMode: (mode) => mode !== ActivationMode.VOICE,
    })
    const bootstrap = createAppBootstrap(deps)

    await bootstrap.start()
    const paramsChangedHandler = listeners.get('app://state-changed')
    const voice = {
      ...DEFAULT_DESKTOP_VIEW_STATE,
      revision: 1,
      mode: ActivationMode.VOICE,
    }
    await paramsChangedHandler?.(desktopViewToSnapshot(voice))

    expect(deps.applyViewState).toHaveBeenLastCalledWith(voice)
    expect(deps.navigateTo).toHaveBeenCalledTimes(1)
    expect(deps.closeAllModals).toHaveBeenCalledTimes(1)

    // back to the screen it already shows: nothing to redo
    await paramsChangedHandler?.(
      desktopViewToSnapshot({
        ...DEFAULT_DESKTOP_VIEW_STATE,
        mode: ActivationMode.EDITOR,
        revision: 2,
      })
    )
    expect(deps.navigateTo).toHaveBeenCalledTimes(1)
  })

  it('starts on the home screen with a mode of the other window', async () => {
    const { deps } = createDeps({
      loadDesktopState: vi.fn(async () => ({
        ...DEFAULT_DESKTOP_VIEW_STATE,
        mode: ActivationMode.VOICE,
      })),
      ownsMode: (mode) => mode !== ActivationMode.VOICE,
    })

    await createAppBootstrap(deps).start()

    expect(deps.navigateTo).toHaveBeenCalledExactlyOnceWith(
      APP_ROUTES.HOME.path
    )
  })
})

describe('bootstrap lifetime', () => {
  it('rolls back subscriptions when loading fails and can retry', async () => {
    const removeEvent = vi.fn()
    const { deps } = createDeps({
      listen: async () => removeEvent,
      loadDesktopState: vi
        .fn()
        .mockRejectedValueOnce(new Error('Failed'))
        .mockResolvedValue(DEFAULT_DESKTOP_VIEW_STATE),
    })
    const bootstrap = createAppBootstrap(deps)
    await expect(bootstrap.start()).rejects.toThrow('Failed')
    expect(removeEvent).toHaveBeenCalledTimes(1)
    await bootstrap.start()
    expect(deps.loadDesktopState).toHaveBeenCalledTimes(2)
  })

  it('does not initialize after a pending load finishes following stop', async () => {
    let resolve!: (params: DesktopViewState) => void
    const { deps } = createDeps({
      loadDesktopState: () =>
        new Promise((done) => {
          resolve = done
        }),
    })
    const bootstrap = createAppBootstrap(deps)
    const pending = bootstrap.start()
    await vi.waitFor(() => expect(resolve).toBeTypeOf('function'))
    bootstrap.stop()
    resolve(DEFAULT_DESKTOP_VIEW_STATE)
    await pending
    expect(deps.initPlugins).not.toHaveBeenCalled()
    expect(deps.applyViewState).not.toHaveBeenCalled()
  })
})

describe('bootstrap snapshot ordering', () => {
  it('does not navigate to an older initial mode after a newer activation', async () => {
    let finish!: (params: DesktopViewState) => void
    const { deps, listeners } = createDeps({
      loadDesktopState: () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    })
    const bootstrap = createAppBootstrap(deps)
    const pending = bootstrap.start()
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    await listeners.get('app://state-changed')?.(
      desktopViewToSnapshot({
        ...DEFAULT_DESKTOP_VIEW_STATE,
        revision: 2,
        mode: ActivationMode.VOICE,
      })
    )
    finish({
      ...DEFAULT_DESKTOP_VIEW_STATE,
      revision: 1,
      mode: ActivationMode.EDITOR,
    })
    await pending
    expect(deps.navigateTo).toHaveBeenCalledExactlyOnceWith(
      APP_ROUTES.VOICE.path
    )
    expect(deps.applyViewState).toHaveBeenCalledTimes(1)
  })
})

it('resynchronizes snapshots on focus and disposes the focus listener', async () => {
  let focus!: () => void
  const remove = vi.fn()
  const { deps } = createDeps({
    addWindowFocusListener: (handler) => {
      focus = handler
      return remove
    },
  })
  const bootstrap = createAppBootstrap(deps)
  await bootstrap.start()
  vi.mocked(deps.loadDesktopState).mockResolvedValueOnce({
    ...DEFAULT_DESKTOP_VIEW_STATE,
    revision: 3,
    mode: ActivationMode.QUICK_INPUT,
  })
  focus()
  await vi.waitFor(() =>
    expect(deps.navigateTo).toHaveBeenLastCalledWith(APP_ROUTES.WRITE.path)
  )
  bootstrap.stop()
  expect(remove).toHaveBeenCalledOnce()
})

it('keeps an active voice modal when reopening the same mode', async () => {
  const { deps } = createDeps({ hasActiveInput: () => true })
  const bootstrap = createAppBootstrap(deps)
  const params = {
    ...DEFAULT_DESKTOP_VIEW_STATE,
    mode: ActivationMode.VOICE,
    activationId: 1,
  }
  await bootstrap.applyParams(params)
  vi.mocked(deps.closeAllModals).mockClear()
  await bootstrap.applyParams({ ...params, revision: 2, activationId: 2 })
  expect(deps.closeAllModals).not.toHaveBeenCalled()
  await bootstrap.applyParams({
    ...params,
    revision: 3,
    mode: ActivationMode.EDITOR,
    activationId: 3,
  })
  expect(deps.closeAllModals).toHaveBeenCalledOnce()
})
