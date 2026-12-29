import {
  DEFAULT_DESKTOP_VIEW_STATE,
  desktopSnapshotToView,
  desktopViewToSnapshot,
  type DesktopSnapshot,
  type DesktopViewState,
  type UserConfig,
  type SessionState,
  type TextInsertionStatus,
} from '@tyco/shared'
import { computed, ref, shallowRef } from 'vue'
import type { DesktopCall, DesktopInvoker } from './ipc-model'

export interface DesktopStateDependencies {
  desktopClient: DesktopInvoker
  call: DesktopCall
  reportFailure: (name: string, message: string) => void
}

/** Applies every snapshot through one revision gate, including write responses. */
export function createDesktopStateModel(deps: DesktopStateDependencies) {
  const desktopState = ref<DesktopViewState>(
    structuredClone(DEFAULT_DESKTOP_VIEW_STATE)
  )
  const insertionStatus = ref<TextInsertionStatus | null>(null)
  const canInsertIntoWindow = computed(
    () =>
      Boolean(desktopState.value.windowId) ||
      insertionStatus.value?.target === 'focusReturn'
  )
  /** The application text goes to, when the window tracker knows it */
  const insertTargetAppName = computed(() =>
    desktopState.value.windowId
      ? (desktopState.value.windowAppName ?? undefined)
      : undefined
  )
  // the config of the last snapshot: a run with its own config never
  // changes what the settings edit and save over
  const savedUserConfig = ref<UserConfig>(desktopState.value.userConfig)
  const executionConfig = shallowRef<{ config: UserConfig }>()
  const hasDesktopSnapshot = ref(false)
  let sessionStateWrites: Promise<unknown> = Promise.resolve()

  const applyViewState = (incoming: DesktopViewState) => {
    if (incoming.revision < desktopState.value.revision) return false
    desktopState.value = incoming
    savedUserConfig.value = incoming.userConfig
    hasDesktopSnapshot.value = true
    return true
  }

  const applySnapshot = (snapshot: DesktopSnapshot) =>
    applyViewState(desktopSnapshotToView(snapshot))

  const loadDesktopState = async () => {
    if (!deps.desktopClient.isAvailable()) {
      applySnapshot(
        desktopViewToSnapshot(deps.desktopClient.getDesktopViewState())
      )
      return desktopState.value
    }
    const response = await deps.desktopClient.invoke('get_desktop_state')
    if (!response.success) {
      const error = new Error(`Could not load desktop state: ${response.error}`)
      deps.reportFailure('get_desktop_state', error.message)
      throw error
    }
    applySnapshot(response.result)
    const insertion = await deps.desktopClient.invoke(
      'get_text_insertion_status'
    )
    insertionStatus.value = insertion.success ? insertion.result : null
    return desktopState.value
  }

  const notLoaded = () => ({
    success: false as const,
    error: 'The desktop state is not loaded yet',
  })

  const saveUserConfig = async (
    userConfig: UserConfig,
    baseConfig: UserConfig = savedUserConfig.value
  ) => {
    if (!hasDesktopSnapshot.value && deps.desktopClient.isAvailable())
      return notLoaded()
    const response = await deps.call('save_user_config', {
      userConfig,
      baseConfig,
    })
    if (!response.success) return response
    applySnapshot(response.result)
    return { success: true as const, result: savedUserConfig.value }
  }

  /** Stores the fields of `patch` over the saved config */
  const updateUserConfig = (patch: Partial<UserConfig>) =>
    saveUserConfig({ ...savedUserConfig.value, ...patch })

  const patchSessionState = (patch: Partial<SessionState>) => {
    if (!hasDesktopSnapshot.value && deps.desktopClient.isAvailable())
      return Promise.resolve(notLoaded())
    const queuedPatch = { ...patch }
    if (patch.recentTranslateLanguages)
      queuedPatch.recentTranslateLanguages = [...patch.recentTranslateLanguages]
    if (patch.recentTranslateSourceLanguages)
      queuedPatch.recentTranslateSourceLanguages = [
        ...patch.recentTranslateSourceLanguages,
      ]
    const write = sessionStateWrites.then(async () => {
      const response = await deps.call('patch_session_state', {
        patch: queuedPatch,
      })
      if (!response.success) return response
      applySnapshot(response.result)
      return {
        success: true as const,
        result: response.result.settings.sessionState,
      }
    })
    sessionStateWrites = write.catch(() => undefined)
    return write
  }

  /**
   * Holds the claimed configuration for the lifetime of a run while saved
   * settings continue to receive snapshots.
   */
  const setExecutionConfig = (userConfig: UserConfig) => {
    const run = { config: userConfig }
    executionConfig.value = run
    return () => {
      if (executionConfig.value === run) executionConfig.value = undefined
    }
  }

  return {
    hasDesktopSnapshot: computed(() => hasDesktopSnapshot.value),
    setExecutionConfig,
    canInsertIntoWindow,
    insertTargetAppName,
    desktopState,
    userConfig: computed(
      () => executionConfig.value?.config ?? desktopState.value.userConfig
    ),
    /** The stored config, without the config of a run in progress */
    savedUserConfig: computed(() => savedUserConfig.value),
    sessionState: computed(() => desktopState.value.sessionState),
    /** Where the user data folder is and whether it can be used */
    userData: computed(() => desktopState.value.userData),
    updateUserConfig,
    applyViewState,
    loadDesktopState,
    saveUserConfig,
    patchSessionState,
  }
}
