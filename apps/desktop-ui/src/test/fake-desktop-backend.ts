import {
  DESKTOP_EVENTS,
  DEFAULT_SESSION_STATE,
  DEFAULT_USER_CONFIG,
  DEFAULT_USER_DATA_STATE,
  ActivationMode,
  type BillingAuthStatus,
  type Chat,
  type DesktopActivationState,
  type DesktopEventPayloads,
  type DesktopCommandArgs,
  type DesktopCommandName,
  type DesktopCommandResult,
  type DesktopErrorPayload,
  type DesktopSnapshot,
  type DesktopWindowState,
  type Dialog,
  type DialogSummary,
  type EditorHistoryItem,
  type SessionState,
  type UserConfig,
  type UserDataState,
} from '@tyco/shared'

type CommandHandler<K extends DesktopCommandName> = (
  args: DesktopCommandArgs<K>
) => DesktopCommandResult<K> | Promise<DesktopCommandResult<K>>

type HandlerMap = { [K in DesktopCommandName]?: CommandHandler<K> }

export interface DesktopCall {
  command: string
  args: unknown
}

export interface FakeDesktopOptions {
  userConfig?: UserConfig
  sessionState?: SessionState
  /** Where the data folder is and whether it can be used */
  userData?: UserDataState
  /** Shorthand for `activation.mode` */
  mode?: ActivationMode
  activation?: Partial<DesktopActivationState>
  window?: Partial<DesktopWindowState>
  history?: EditorHistoryItem[]
  chats?: Chat[]
  dialogs?: Dialog[]
  onEvent?: <K extends keyof DesktopEventPayloads>(
    event: K,
    payload: DesktopEventPayloads[K]
  ) => void | Promise<void>
}

/** A native command failure as the Rust side serializes it. */
export class FakeDesktopError extends Error {
  constructor(readonly payload: DesktopErrorPayload) {
    super(payload.message)
  }
}

/**
 * An in-memory desktop backend shared by the jsdom tests
 * (`install-fake-desktop.ts`) and the Playwright tests
 * (`browser-tests/support/fake-desktop.ts`). It keeps the state that the UI
 * reads back (config, session, history, chats) and records every command; a
 * test replaces any command with `handle`. It knows nothing of how commands
 * reach it.
 */
export class FakeDesktopBackend {
  protected emitEvent<K extends keyof DesktopEventPayloads>(
    event: K,
    payload: DesktopEventPayloads[K]
  ) {
    return this.options.onEvent?.(event, payload)
  }

  readonly calls: DesktopCall[] = []
  /** Commands without an explicit handler; always fail fixture teardown. */
  readonly unhandledCommands = new Set<string>()

  isFocused = true
  userConfig: UserConfig
  sessionState: SessionState
  userData: UserDataState
  activation: DesktopActivationState
  window: DesktopWindowState
  history: EditorHistoryItem[]
  chats: Chat[]
  dialogs: Dialog[]
  billingAuth: BillingAuthStatus

  private revision = 1
  private nextId = 1
  private readonly handlers: HandlerMap = {}

  constructor(private readonly options: FakeDesktopOptions = {}) {
    this.userConfig = structuredClone(
      options.userConfig ?? { ...DEFAULT_USER_CONFIG, isInDevelopment: true }
    )
    this.sessionState = structuredClone(
      options.sessionState ?? DEFAULT_SESSION_STATE
    )
    this.userData = structuredClone(options.userData ?? DEFAULT_USER_DATA_STATE)
    this.activation = {
      activationId: 1,
      windowId: null,
      selectedText: null,
      mode: options.mode ?? ActivationMode.EDITOR,
      actionPageIndex: null,
      customActionIndex: null,
      historyOrigin: null,
      settingsTab: null,
      commandRun: null,
      actionOrigin: null,
      ...structuredClone(options.activation),
    }
    this.window = {
      isWindowShown: true,
      windowProfile: 'sheet',
      canMoveOverlay: true,
      canListen: true,
      canListenToApps: true,
      ...options.window,
    }
    this.history = structuredClone(options.history ?? [])
    this.chats = structuredClone(options.chats ?? [])
    this.dialogs = structuredClone(options.dialogs ?? [])
    this.billingAuth = { state: 'signedOut', account: null, isConfigured: true }
    this.installDefaultHandlers()
  }

  handle<K extends DesktopCommandName>(command: K, handler: CommandHandler<K>) {
    ;(this.handlers as Record<string, unknown>)[command] = handler
  }

  callsOf<K extends DesktopCommandName>(command: K): DesktopCommandArgs<K>[] {
    return this.calls
      .filter((call) => call.command === command)
      .map((call) => call.args as DesktopCommandArgs<K>)
  }

  /** Marks a state change made outside a command, for the next snapshot. */
  touch() {
    this.revision++
  }

  snapshot(): DesktopSnapshot {
    return {
      revision: this.revision,
      activation: structuredClone(this.activation),
      window: { ...this.window },
      settings: {
        userConfig: structuredClone(this.userConfig),
        sessionState: structuredClone(this.sessionState),
        userData: structuredClone(this.userData),
      },
    }
  }

  /** Runs a command and wraps its outcome in the envelope of `ipc.rs`. */
  async dispatch(command: string, args: unknown) {
    if (args && typeof args === 'object' && '__tycoBinary' in args) {
      const binary = args as { __tycoBinary: number[]; meta: unknown }
      args = { bytes: new Uint8Array(binary.__tycoBinary), meta: binary.meta }
    }
    this.calls.push({ command, args })
    const handler = (this.handlers as Record<string, unknown>)[command] as
      ((args: unknown) => unknown) | undefined
    if (command === 'plugin:window|is_visible') return { ok: true, value: true }
    if (command === 'plugin:window|is_focused')
      return { ok: true, value: this.isFocused }
    if (!handler) this.unhandledCommands.add(command)
    try {
      if (!handler) throw new Error(`Unhandled desktop command: ${command}`)
      const value = await handler(args)
      return { ok: true, value: value ?? null }
    } catch (error) {
      return {
        ok: false,
        error:
          error instanceof FakeDesktopError
            ? error.payload
            : { code: 'operationFailed', message: String(error) },
      }
    }
  }

  private generateId(prefix: string) {
    return `${prefix}-${this.nextId++}`
  }

  private installDefaultHandlers() {
    const noop = () => undefined

    this.handle('get_desktop_state', () => this.snapshot())
    // Deliberately limited to single-writer saves. Native merge/validation is
    // covered by Rust and desktop smoke tests; never silently emulate it here.
    this.handle('save_user_config', ({ userConfig, baseConfig }) => {
      if (JSON.stringify(baseConfig) !== JSON.stringify(this.userConfig))
        throw new Error('Stale config requires an explicit test handler')
      this.userConfig = structuredClone(userConfig)
      this.revision++
      return this.snapshot()
    })
    this.handle('patch_session_state', ({ patch }) => {
      this.sessionState = {
        ...this.sessionState,
        ...patch,
        lastProfileChatIds: {
          ...this.sessionState.lastProfileChatIds,
          ...patch.lastProfileChatIds,
        },
      }
      this.revision++
      return this.snapshot()
    })

    this.handle('get_editor_history', () => structuredClone(this.history))
    this.handle('add_editor_history_item', ({ entry }) => {
      if (entry.id) {
        const existing = this.history.find((item) => item.id === entry.id)
        if (!existing) return null
        if (existing.kind !== 'draft') return existing.id
        this.history = this.history.filter((item) => item.id !== entry.id)
      }
      const {
        operation,
        origin,
        instruction,
        id: inputId,
        profileId,
        pluginId,
        chatId,
        failure,
        ...rest
      } = entry
      const id = inputId ?? this.generateId('history')
      this.history.unshift({
        ...rest,
        ...(operation ? { operation } : {}),
        ...(origin ? { origin } : {}),
        ...(instruction ? { instruction } : {}),
        ...(profileId ? { profileId } : {}),
        ...(pluginId ? { pluginId } : {}),
        ...(chatId ? { chatId } : {}),
        ...(failure ? { failure } : {}),
        id,
        createdAt: Date.now(),
      })
      return id
    })
    this.handle('delete_editor_history_item', ({ id }) => {
      this.history = this.history.filter((item) => item.id !== id)
    })
    this.handle('clear_editor_history', () => {
      this.history = []
    })
    this.handle('restore_editor_history_item', ({ item }) => {
      this.history = this.history.filter((entry) => entry.id !== item.id)
      this.history.push(structuredClone(item))
      this.history.sort((a, b) => b.createdAt - a.createdAt)
    })
    this.handle('set_editor_history_item_result', ({ id, result }) => {
      const item = this.history.find((entry) => entry.id === id)
      if (item) item.result = result
      if (item && result.trim()) delete item.failure
    })
    this.handle('set_editor_history_item_failure', ({ id, failure }) => {
      const item = this.history.find((entry) => entry.id === id)
      if (item?.kind === 'source' && !item.result) item.failure = failure
    })
    this.handle('set_editor_history_item_applied', ({ id, resultText }) => {
      const trimmed = resultText?.trim()
      const item = id
        ? this.history.find(
            (entry) => entry.id === id && entry.kind === 'source'
          )
        : trimmed
          ? this.history.find(
              (entry) =>
                entry.kind === 'source' && entry.result?.trim() === trimmed
            )
          : undefined
      if (item) item.isResultApplied = true
    })

    this.handle('list_chats', () =>
      this.chats.map(
        ({ id, title, lastMessageAt, projectId, isQuickRequest }) => ({
          id,
          title,
          lastMessageAt,
          ...(projectId ? { projectId } : {}),
          ...(isQuickRequest !== undefined ? { isQuickRequest } : {}),
        })
      )
    )
    this.handle('get_chat', ({ id }) =>
      structuredClone(this.chats.find((chat) => chat.id === id) ?? null)
    )
    this.handle('save_chat', ({ chat }) => {
      this.chats = [
        structuredClone(chat),
        ...this.chats.filter((item) => item.id !== chat.id),
      ]
    })
    this.handle('delete_chat', ({ id }) => {
      const removed = this.chats.find((chat) => chat.id === id) ?? null
      this.chats = this.chats.filter((chat) => chat.id !== id)
      return removed
    })
    this.handle('rename_chat', ({ id, title }) => {
      const chat = this.chats.find((item) => item.id === id)
      if (chat) chat.title = title
    })
    this.handle('clear_chats', () => {
      this.chats = []
    })
    this.handle('search_chats', ({ query }) =>
      this.chats
        .filter((chat) =>
          JSON.stringify(chat).toLowerCase().includes(query.toLowerCase())
        )
        .map((chat) => chat.id)
    )
    this.handle('sync_chat_images', noop)

    const toDialogSummary = (dialog: Dialog): DialogSummary => ({
      id: dialog.id,
      title: dialog.title,
      preview: dialog.segments
        .map((segment) =>
          segment.translationState === 'complete' && segment.translation
            ? segment.translation
            : segment.text
        )
        .join(' ')
        .slice(0, 140),
      startedAt: dialog.startedAt,
      updatedAt: dialog.updatedAt,
      durationMs: Math.max(
        0,
        Math.max(
          dialog.startedAt,
          ...dialog.segments.map((s) => s.endMs),
          ...(dialog.sessionBreaks ?? []).map((b) => b.timestampMs)
        ) - dialog.startedAt
      ),
      segmentCount: dialog.segments.length,
      source: dialog.source,
      translationTargetLanguage: dialog.translationTargetLanguage,
      recordingCount: (dialog.recordingFiles ?? []).length,
      hasIncompleteRecording:
        (dialog.incompleteRecordingFiles ?? []).length > 0,
    })

    this.handle('list_dialogs', () =>
      [...this.dialogs]
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .map(toDialogSummary)
    )
    this.handle('get_dialog', ({ id }) =>
      structuredClone(this.dialogs.find((dialog) => dialog.id === id) ?? null)
    )
    // like the desktop, every change is announced on `DIALOGS_CHANGED`
    const announceDialogs = () =>
      this.emitEvent(DESKTOP_EVENTS.DIALOGS_CHANGED, {
        removedDialogIds: [],
        isCleared: false,
      })
    this.handle('save_dialog', async ({ dialog }) => {
      this.dialogs = [
        structuredClone(dialog),
        ...this.dialogs.filter((item) => item.id !== dialog.id),
      ]
      await announceDialogs()
    })
    this.handle('rename_dialog', async ({ id, title }) => {
      const dialog = this.dialogs.find((item) => item.id === id)
      if (dialog) dialog.title = title.trim()
      await announceDialogs()
    })
    this.handle('delete_dialog', ({ id }) => {
      const removed = this.dialogs.find((dialog) => dialog.id === id) ?? null
      this.dialogs = this.dialogs.filter((dialog) => dialog.id !== id)
      return removed
    })
    this.handle('release_dialog_recordings', noop)
    this.handle('clear_dialogs', () => {
      this.dialogs = []
    })
    this.handle('search_dialogs', ({ query }) =>
      this.dialogs
        .filter((dialog) =>
          JSON.stringify(dialog).toLowerCase().includes(query.toLowerCase())
        )
        .map((dialog) => dialog.id)
    )
    this.handle('open_recordings_folder', noop)
    this.handle('check_dialog_recordings', ({ files }) => files.map(() => true))
    this.handle(
      'dialog_recording_stream_url',
      () =>
        'http://127.0.0.1:12345/tyco-call-recording/token/recording/id/call.opus'
    )
    this.handle('discard_dialog_recording', noop)

    this.handle('list_ai_profiles', () => [])
    this.handle('get_ai_profile', () => {
      throw new FakeDesktopError({
        code: 'notFound',
        message: 'Profile not found',
      })
    })
    this.handle('list_ai_workspaces', () => [
      {
        workspaceId: '',
        name: '',
        path: '/home/tester/.local/share/tyco/ai',
        isMain: true,
        status: 'connected',
        isWritableByOthers: false,
        chatHistory: {},
      },
    ])
    this.handle('list_ai_projects', () => [])
    // a fresh workspace: profiles have no memory yet
    this.handle('list_ai_profile_memory_topics', () => [])
    this.handle('read_ai_profile_memory', () => '')
    this.handle('peek_ai_profile_memory', () => '')
    this.handle('save_ai_profile_memory', () => undefined)
    this.handle('save_compacted_ai_profile_memory', () => undefined)
    this.handle('list_ai_profile_memory_journal', () => [])
    this.handle('list_ai_profile_memory_changes', () => [])
    this.handle('open_ai_profile_memory_journal', () => undefined)
    this.handle('delete_ai_profile_memory_journal', () => undefined)
    this.handle('list_installed_plugins', () => [])
    this.handle('get_secret_statuses', () => {
      const statuses: DesktopCommandResult<'get_secret_statuses'> = {}
      if (this.billingAuth.state === 'signedIn') {
        statuses['llm.billing'] = {
          origins: ['http://localhost:3011'],
          available: true,
        }
      }
      return statuses
    })
    this.handle('get_secret_vault_state', () => 'available')
    this.handle('get_billing_auth_status', () =>
      structuredClone(this.billingAuth)
    )
    this.handle('sign_in_billing', async () => {
      this.billingAuth = {
        state: 'signedIn',
        account: {
          accountId: 'acc-test',
          email: 'tester@example.com',
          emailVerified: true,
          displayName: 'Test User',
          status: 'active',
          products: [
            {
              productId: 'prod-tyco',
              productCode: 'tyco',
              productName: 'TyCo',
              balanceMilli: 5000,
              heldMilli: 0,
              debtMilli: 0,
              planQuotaMilli: 5000,
              planRemainingMilli: 5000,
              extraRemainingMilli: 0,
              extraGrantedMilli: 0,
              activePlanName: null,
            },
          ],
        },
        isConfigured: true,
      }
      await this.emitEvent(
        DESKTOP_EVENTS.BILLING_AUTH_CHANGED,
        structuredClone(this.billingAuth)
      )
      return structuredClone(this.billingAuth)
    })
    this.handle('cancel_billing_sign_in', noop)
    this.handle('sign_out_billing', async () => {
      this.billingAuth = {
        state: 'signedOut',
        account: null,
        isConfigured: true,
      }
      await this.emitEvent(
        DESKTOP_EVENTS.BILLING_AUTH_CHANGED,
        structuredClone(this.billingAuth)
      )
      return structuredClone(this.billingAuth)
    })
    this.handle('refresh_billing_account', async () => {
      await this.emitEvent(
        DESKTOP_EVENTS.BILLING_AUTH_CHANGED,
        structuredClone(this.billingAuth)
      )
      return structuredClone(this.billingAuth)
    })
    this.handle('get_hotkey_provider_info', () => ({
      provider: 'global-shortcut',
      canConfigure: true,
      actions: {},
      systemTriggers: {},
      registered: true,
      defaults: {},
      commands: {},
      platform: 'linux',
    }))
    this.handle('get_system_info', () => ({
      os: 'Linux (Test Linux)',
      arch: 'x86_64',
      displayServer: 'wayland',
      desktop: 'KDE',
    }))
    this.handle('get_storage_info', () => ({
      locations: [
        { kinds: ['device'], path: '/home/tester/.config/tyco' },
        { kinds: ['state', 'logs'], path: '/home/tester/.local/state/tyco' },
        { kinds: ['cache'], path: '/home/tester/.cache/tyco' },
      ],
      userData: {
        path: '/home/tester/.local/share/tyco',
        defaultPath: '/home/tester/.local/share/tyco',
        isDefault: true,
        status: 'connected',
        isWritableByOthers: false,
        deviceId: 'test-device',
        platform: 'linux',
      },
    }))

    this.handle('get_text_insertion_status', () => ({
      keys: 'ready',
      target: 'tracked',
      missingClipboardTools: [],
    }))
    this.handle('log_client_message', noop)
    this.handle('log_command_run', noop)
    this.handle('mark_activation_metric', noop)
    this.handle('submit_activation_metric_value', noop)
    this.handle('confirm_screenshot_crop', noop)
    this.handle('cancel_screenshot_crop', noop)
    this.handle('capture_chat_screenshot', () => null)
    this.handle('set_operation_catalog', noop)
    this.handle('set_tray_menu_labels', noop)
    this.handle('get_quiet_run_status', () => null)
    this.handle('supply_command_run_input', noop)
    this.handle('set_tray_recording', noop)
    this.handle('activate_mode', noop)
    this.handle('exit_app', noop)
    this.handle('list_input_devices', () => [])
  }
}
