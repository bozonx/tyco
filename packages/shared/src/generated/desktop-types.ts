// Generated from src-tauri by scripts/generate-desktop-commands.mjs.
// Do not edit: run pnpm generate:desktop.
// Source hash: 7690d7c5721b66bd0bef513fd93a192f4996e10180180ded9144f343131a2c9a
import type { PluginManifest } from '@tyco/plugin-sdk'
import type { ChatMessagePart } from '../desktop/chat'
import type { UserConfig } from '../user-config'

export type AccessDecision = 'once' | 'always' | 'deny'

/**
 * Asks the open action menu of `activation_id` to turn to `page_index`, or to
 * advance to the next page when `page_index` repeats the last requested page.
 */
export type ActionPageTurnEvent = { activationId: number; pageIndex: number }

/** A moment of an activation the webview reports. */
export type ActivationMetricMark = 'frame' | 'dom-focus' | 'first-char'

/** Asks the quick window to start or collect the activation metrics `id`. */
export type ActivationMetricsRequest = { id: number }

export type ActivationMode =
  | 'editor'
  | 'quickInput'
  | 'chat'
  | 'voiceCommands'
  | 'voice'
  | 'listen'
  | 'selectionActions'
  | 'correction'
  | 'translation'
  | 'styling'
  | 'transformation'
  | 'quickAiRequest'
  | 'voiceQuickAiRequest'
  | 'screenshotQuickAiRequest'
  | 'voiceScreenshotQuickAiRequest'
  | 'chatPrompts'
  | 'favorites'
  | 'history'
  | 'dialog'
  | 'config'
  | 'customAction'
  | 'commandRun'

/** The class of a destination address. */
export type AddressClass = 'public' | 'loopback' | 'private' | 'blocked'

/** A file attached to the conversation, as the webview names it. */
export type AiAttachedFile = {
  /** The file name the model reaches it by, unique in the conversation. */
  name: string
  /** The id of the original in the conversation's file store. */
  id: string
}

/** A change the user is asked about, before it is made. */
export type AiFileChangePreview = {
  path: string
  /** None for a file the change creates. */
  before: string | null
  after: string
}

export type AiFileEntry = {
  /** A folder's path ends with `/`. */
  path: string
  kind: AiFileEntryKind
  size?: number
  /** When the file was last changed, in milliseconds since the Unix epoch. */
  modifiedAt?: number
  /**
   * How many entries a folder whose content is not listed holds: one at the
   * depth limit, or one left out.
   */
  itemCount?: number
  /** Why a folder's content is not listed, though the walk went that deep. */
  skipped?: AiFileSkippedFolder
  /** The name says the file may hold passwords or keys, see `sensitive_files`. */
  isSensitive?: boolean
}

export type AiFileEntryKind = 'file' | 'dir'

/** A folder the model may reach, as the profile sees it. */
export type AiFileRoot = {
  /** What the model calls it: `workspace` or `projects/<id>`. */
  path: string
  /** The project's name; none for the workspace. */
  name?: string
  description?: string
  read: ProjectAccessMode
  write: ProjectAccessMode
  /** Never freer than `write`. */
  delete: ProjectAccessMode
  /**
   * The file of instructions for agents at the top of a project: `AGENTS.md`,
   * or `CLAUDE.md` without it.
   */
  instructionFile?: string
  /**
   * Why the folder cannot be reached on this device: an external project
   * without its folder here.
   */
  unavailable?: string
}

export type AiFileSearchMatch = {
  path: string
  /** None when the file matched by its name. */
  line?: number
  text?: string
}

/** Why a listing does not go into a folder. */
export type AiFileSkippedFolder = 'ignored' | 'generated'

/** One replacement of an `EditFile`. */
export type AiFileTextEdit = {
  oldText: string
  newText: string
  replaceAll?: boolean
}

/** What a file tool did, for the webview to tell the model. */
export type AiFileToolOutput =
  | {
      operation: 'listDir'
      path: string
      entries: Array<AiFileEntry>
      isTruncated: boolean
      /** Files `.gitignore` leaves out of the listing, not named. */
      ignoredFileCount?: number
    }
  | {
      operation: 'readFile'
      path: string
      content: string
      startLine: number
      endLine: number
      totalLines: number
      /** The offset to read on from; none at the end of the file. */
      nextOffset?: number
      /** Characters to skip when continuing a partially read line. */
      nextCharacterOffset?: number
      /**
       * The version of the whole file, which a write or an edit names to show
       * that the file was read and has not changed since; none for an
       * attachment, which is never changed.
       */
      version?: string
    }
  | { operation: 'readDocument'; path: string; mediaType: string }
  | {
      operation: 'searchFiles'
      matches: Array<AiFileSearchMatch>
      isTruncated: boolean
      /**
       * Files that may hold secrets, whose content was not searched: read one
       * to see it, which asks the user.
       */
      skippedSensitive?: Array<string>
    }
  | {
      operation: 'writeFile'
      path: string
      isCreated: boolean
      bytes: number
      /** The version of the file as written, to change it again. */
      version: string
    }
  | {
      operation: 'editFile'
      path: string
      replacementCount: number
      version: string
    }
  | { operation: 'movePath'; from: string; to: string }
  | { operation: 'deletePath'; path: string }

/** One call of a file tool, as the webview sends it. */
export type AiFileToolRequest =
  | {
      operation: 'listDir'
      /** Empty lists the roots. */
      path?: string
      depth?: number | null
      /** A glob on file names, e.g. `*.md`. */
      pattern?: string | null
      /** Lists what `.gitignore` leaves out too. */
      includeIgnored?: boolean
    }
  | {
      operation: 'readFile'
      path: string
      /** The first line to read, from 1. */
      offset?: number | null
      /** Characters to skip in the first line, from 0 (Unicode scalar values). */
      characterOffset?: number | null
      /** How many lines to read. */
      limit?: number | null
      /** Whole lines are read up to this many characters. */
      maxCharacters?: number | null
    }
  | {
      operation: 'searchFiles'
      /** Empty searches every root the profile may read. */
      path?: string
      /** Text the lines must contain. */
      query?: string | null
      /** A glob the file names must match. */
      namePattern?: string | null
      isRegex?: boolean
    }
  | {
      operation: 'writeFile'
      path: string
      content: string
      createOnly?: boolean
      /**
       * The `version` the conversation last read or wrote of the file:
       * replacing an existing file needs it, and it must still match.
       */
      readVersion?: string | null
    }
  | {
      operation: 'editFile'
      path: string
      /**
       * Applied one after another, each to the result of the one before; all of
       * them or none.
       */
      edits: Array<AiFileTextEdit>
      /** As for `WriteFile`: an edit needs it. */
      readVersion?: string | null
    }
  | { operation: 'movePath'; from: string; to: string }
  | { operation: 'deletePath'; path: string }

/** A profile; its root instruction lives next to it in `SOUL.md`. */
export type AiProfile = {
  id: string
  name: string
  /** The model the profile's chats run on; the first usable one when unset. */
  modelId?: string
  /**
   * The model last picked for quick AI requests in this profile; the quick
   * request model of the settings when unset.
   */
  quickRequestModelId?: string
  /** Overrides the temperature of the model; the model's own when unset. */
  temperature?: number
  /** Caps the answer length below the model's own limit. */
  maxOutputTokens?: number
  projectPermissions: { [key in string]: ProjectPermission }
  /**
   * The defaults of every source and tool when unset, see
   * [`ProfileToolSettings`].
   */
  tools?: ProfileToolSettings
  /** Long-term memory mode; defaults to `auto`. */
  memoryMode: ProfileMemoryMode
  /**
   * What the `http_request` tool may reach; the local destinations are in
   * `tools.httpLocal` of the device.
   */
  http?: HttpSettings
  /**
   * Access to the profile's own `workspace/` folder in chat; defaults to
   * `readAndCreate`.
   */
  profileFilesAccess?: ProfileFilesAccess
  /**
   * Narrow permissions remembered from chat approvals (public HTTP origins and
   * leak targets).
   */
  chatApprovals?: ProfileChatApprovals
  createdAt: number
  updatedAt: number
  /**
   * The SHA-256 of the file as it was read, for a save to check that no other
   * device or editor changed it since; never stored in the file.
   */
  revision?: string
}

export type AiProject = {
  id: string
  name: string
  description?: string
  isExternal: boolean
  targetPath?: string
  createdAt: number
  updatedAt: number
  /**
   * The SHA-256 of the file as it was read, for a save to check that no other
   * device or editor changed it since; never stored in the file.
   */
  revision?: string
  /**
   * The folder of an external project lies inside the data folder or a
   * workspace and is synced with it; never stored in the file.
   */
  isInsideSyncedFolder?: boolean
  /** The project folder cannot be opened on this device. */
  isFolderUnavailable?: boolean
  /** Last use on this device, in Unix milliseconds. */
  lastUsedAt?: number
}

export type AiWebToolOutput =
  | { operation: 'search'; results: Array<WebSearchResultItem> }
  | {
      operation: 'fetch'
      url: string
      title?: string
      /** The page from `offset`, at most `maxCharacters` long */
      content: string
      offset: number
      totalCharacters: number
    }

export type AiWebToolRequest =
  | {
      operation: 'search'
      query: string
      count?: number
      /**
       * Two-letter country code for regional results (Jina `gl`, e.g. `us`,
       * `ru`).
       */
      country?: string
      /** Language code for search results (Jina `hl`, e.g. `en`, `ru`). */
      language?: string
      /** City or region name for localized search (e.g. `Moscow, Russia`). */
      location?: string
      /** 1-based search results page number. */
      page?: number
      /**
       * Restrict search results to a single domain or URL prefix (Jina
       * `X-Site`).
       */
      site?: string
    }
  | {
      operation: 'fetch'
      url: string
      maxCharacters?: number
      /** The character the returned page starts at, to read on after a cut */
      offset?: number
      /**
       * Preferred browser locale for rendering the page (Jina `X-Locale`, e.g.
       * `en-US`).
       */
      locale?: string
    }

/** An application that plays sound right now. */
export type AudioApp = {
  id: string
  label: string
  iconName?: string
  /** The loudest of its streams, from 0 to 1. */
  level: number
}

/** What a watch sends through its channel. */
export type AudioAppsEvent = { type: 'apps'; apps: Array<AudioApp> }

/** An input device (microphone) available on this machine. */
export type AudioInputDevice = { id: string; label: string; isDefault: boolean }

export type BillingAccountInfo = {
  accountId: string
  email: string | null
  emailVerified: boolean | null
  displayName: string | null
  status: string
  products: Array<BillingProductBalance>
}

export type BillingAuthState =
  'signedOut' | 'signingIn' | 'signedIn' | 'vaultUnavailable'

export type BillingAuthStatus = {
  state: BillingAuthState
  account: BillingAccountInfo | null
  isConfigured: boolean
}

export type BillingProductBalance = {
  productId: string
  productCode: string
  productName: string
  balanceMilli: number
  heldMilli: number
  debtMilli: number
  planQuotaMilli: number
  planRemainingMilli: number
  extraRemainingMilli: number
  extraGrantedMilli: number
  activePlanName: string | null
}

/** What ended a capture with an error. */
export type CaptureFailureKind = 'microphone' | 'playback' | 'backlog'

/** Where the audio of a capture comes from. */
export type CaptureSource =
  | { kind: 'microphone' }
  | { kind: 'microphoneTest' }
  | { kind: 'systemMix' }
  | { kind: 'microphoneAndSystemMix' }
  | { kind: 'application'; appId: string }
  | { kind: 'dialog'; isMicrophoneEnabled: boolean }

export type Chat = {
  id: string
  title: string
  /** Unix time in milliseconds. */
  lastMessageAt: number
  messages: Array<ChatMessage>
  isQuickRequest?: boolean
  /** What the user allowed "in this chat"; given back when it is reopened. */
  toolPermissions?: ChatToolPermissions
  /** The project ID within this profile's workspace. */
  projectId?: string
}

/** A text the user attached to a chat message. */
export type ChatAttachment = {
  text: string
  /**
   * Where the attached text came from; unknown for attachments stored before it
   * was kept.
   */
  source?: ChatAttachmentSource
  name?: string
  mediaType?: string
  /**
   * The original of an attached file, kept with the conversation; none for a
   * text that is not a file.
   */
  file?: ChatAttachmentFile
}

/** The original of an attached file in the conversation's file store. */
export type ChatAttachmentFile = {
  /** The SHA-256 of the bytes, which names the stored file. */
  id: string
  size: number
}

/**
 * Where an attached text came from: `selection` was selected in another
 * application, the others come from the editor of the app.
 */
export type ChatAttachmentSource =
  'selection' | 'editorSelection' | 'editorText'

export type ChatFileMeta = {
  /** Holds the file until a sync of the chat releases it. */
  importId: string
}

/** A normalized image owned by the chat image store. */
export type ChatImage = {
  id: string
  mediaType: ChatImageMediaType
  width: number
  height: number
  size: number
  name?: string
}

export type ChatImageMediaType = 'image/webp'

export type ChatImageMeta = {
  /** Holds the image until a sync of the chat releases it. */
  importId: string
  name?: string | null
}

export type ChatMessage = {
  role: ChatRole
  content: string
  attachments?: Array<ChatAttachment>
  images?: Array<ChatImage>
  /** The steps of an answer that used tools; chats saved before them have none. */
  parts?: Array<ChatMessagePart>
  status?: ChatMessageStatus
  billingRequestIds?: Array<string>
}

export type ChatMessageStatus =
  'complete' | 'stopped' | 'failed' | 'interrupted'

export type ChatRole = 'user' | 'assistant' | 'developer'

export type ChatSummary = {
  id: string
  title: string
  /** Unix time in milliseconds. */
  lastMessageAt: number
  isQuickRequest?: boolean
  projectId?: string
}

/** The tool permissions a chat keeps for itself. */
export type ChatToolPermissions = {
  /** The approval keys allowed for the chat. */
  allowed: Array<string>
  /** The targets allowed to receive data once the chat held personal data. */
  leakAllowed: Array<string>
  /** HTTP origins (and secret bindings) allowed for the chat. */
  httpApprovals?: Array<HttpOriginApproval>
}

/**
 * A live conversation, with its images if any, transferred to the main chat
 * without a history round trip.
 */
export type ChatTransfer = {
  chat: Chat
  question: string | null
  /** The profile whose chat receives the conversation; none for Ask AI */
  profileId: string | null
}

/**
 * A chat history changed: every window reloads its list, and a window showing a
 * removed chat leaves it instead of writing it back.
 */
export type ChatsChangedEvent = {
  /** `None` for the chats of "Ask AI". */
  profileId?: string | null
  /** The chats that are gone. */
  removedChatIds: Array<string>
  /** Every chat of the history is gone. */
  isCleared: boolean
}

export type ClientLogLevel = 'error' | 'warn' | 'info' | 'debug'

export type ClipboardImageMeta = { width: number; height: number }

/** Effective input for one configured command, computed by its tool registry. */
export type CommandInputDescription = {
  operationConfig: Record<string, unknown>
  input: OperationCatalogInput
  inputSchema: Record<string, unknown>
  recipientRevision?: string | null
  availableToAgent?: boolean | null
}

/** What the command overlay runs once it has taken the job. */
export type CommandRunPayload = {
  commandId: string
  text?: string
  input?: Record<string, unknown>
  /**
   * The selection the call captured, for `{{SELECTION}}`; it is the text too,
   * see `RunRequest::selection`.
   */
  selectionText?: string
  /** The quick window does not receive config changes made elsewhere. */
  userConfig: UserConfig
}

/** One run of a library command, as the command overlay reports it. */
export type CommandRunRecord = {
  commandId: string
  name: string
  source: CommandRunSource
  /** The text the command got; absent for a command that takes none. */
  text?: string | null
  success: boolean
  /** Why it failed, or what it reported. */
  message?: string | null
}

export type CommandRunRejectedEvent = {
  /** The command that was not started. */
  commandName: string
  /** The command that runs. */
  runningCommandName: string
}

/** The run the command overlay shows, see `ActivationSnapshot::command_run`. */
export type CommandRunRequest = {
  jobId: string
  commandId: string
  commandName: string
  /**
   * An external call asks for the selection while that is not allowed: the
   * overlay asks the user first.
   */
  needsAccess: boolean
  /** The output is to replace the selection, not only to be returned. */
  replace: boolean
  /** Started by a caller outside Tyco, not by a hotkey or a menu. */
  isExternal: boolean
}

/** Where a command or a tool is invoked from. */
export type CommandRunSource =
  'menu' | 'toolbar' | 'launcher' | 'voice' | 'external' | 'chat' | 'selection'

export type CropRect = { x: number; y: number; width: number; height: number }

export type DesktopActivationState = {
  activationId: number
  windowId: string | null
  /**
   * A short name of the application `target_window_id` belongs to, when the
   * window tracker knows it, e.g. `Firefox`.
   */
  windowAppName?: string
  selectedText: string | null
  /** Explicit text passed when opening quick input from another workflow. */
  quickInputText?: string
  /** The requested AI profile for this screenshot activation. */
  screenshotProfileId?: string
  screenshots?: Array<ChatImage>
  screenshot?: ChatImage
  mode: ActivationMode | null
  /**
   * The page of `actionPages` the menu opens on, for `selectionActions`; `None`
   * or 0 for the first one.
   */
  actionPageIndex: number | null
  /** The slot index for `customAction`; `None` or 0 for the first one. */
  customActionIndex: number | null
  /** The source the history opens filtered by, e.g. from the quick input. */
  historyOrigin: EditorHistoryOrigin | null
  /** The tab the settings open on, e.g. from a menu that has nothing to show. */
  settingsTab: string | null
  /** The run the command overlay shows, for `commandRun`. */
  commandRun: CommandRunRequest | null
  /**
   * The mode that opened this activation, e.g. `dialog` for returning back with
   * Esc.
   */
  actionOrigin: ActivationMode | null
}

/**
 * What went wrong with a desktop command, for the webview to decide on; the
 * message is for people.
 */
export type DesktopErrorCode =
  | 'operationFailed'
  | 'pasteClipboardFallback'
  | 'configConflict'
  | 'serviceUnavailable'
  | 'busy'
  | 'captureBusy'
  | 'permissionDenied'
  | 'resourceLimit'
  | 'invalidInput'
  | 'notFound'
  | 'fileTooLarge'
  | 'unsupportedConfig'
  | 'userDataUnavailable'
  | 'variableNotSet'
  | 'workspaceUnavailable'
  | 'projectUnavailable'
  | 'stale'
  | 'alreadyExists'
  | 'staleRevision'
  | 'runtimeError'
  | 'ioError'
  | 'invalidData'

/** How every failed command reaches the webview. */
export type DesktopErrorPayload = { code: DesktopErrorCode; message: string }

export type DesktopSettingsState = {
  userConfig: UserConfig
  sessionState: SessionState
  /** Where the user data folder is and whether it can be used. */
  userData: UserDataState
}

/** Wire state is grouped by domain; all domains share a coherent revision. */
export type DesktopSnapshot = {
  revision: number
  activation: DesktopActivationState
  window: DesktopWindowState
  settings: DesktopSettingsState
}

export type DesktopWindowState = {
  isWindowShown: boolean
  windowProfile: WindowProfile
  /**
   * The quick window can be dragged: not on a layer-shell surface, whose place
   * only its anchor and margins set.
   */
  canMoveOverlay: boolean
  /** The sound the computer plays can be recorded, see `platform::audio`. */
  canListen: boolean
  /** A single application can be recorded. */
  canListenToApps: boolean
}

/**
 * A saved dialog session stored in `dialogs/<id>.json`, with its audio files
 * kept in `dialogs/recordings/<id>/`.
 */
export type Dialog = {
  id: string
  /** Optional user-assigned title; empty when untitled. */
  title: string
  /** Unix time in milliseconds when the dialog started. */
  startedAt: number
  /** Unix time in milliseconds when the dialog was last updated. */
  updatedAt: number
  source: DialogSource
  /** Target language of translations in this dialog; empty when untranslated. */
  translationTargetLanguage: string
  segments: Array<DialogSegment>
  sessionBreaks?: Array<DialogSessionBreak>
  /** File names in `dialogs/recordings/<id>/`. */
  recordingFiles?: Array<string>
  /** Recordings that stopped early before their capture ended. */
  incompleteRecordingFiles?: Array<string>
}

/** A span in which a side's audio is missing or could not be confirmed by STT. */
export type DialogAudioGap = {
  side: DialogSide
  endMs: number
  isUnconfirmed: boolean
}

/** Whether a session break started or resumed a dialog. */
export type DialogBreakAction = 'started' | 'resumed'

/** One settled piece of recognized speech in a saved dialog. */
export type DialogSegment = {
  id: string
  side: DialogSide
  startMs: number
  endMs: number
  text: string
  /** The last recognition hypothesis when the stream ended mid-segment. */
  isIncomplete?: boolean
  translation?: string
  translationState: DialogTranslationState
}

/** A divider marking a session boundary or an audio gap. */
export type DialogSessionBreak = {
  id: string
  timestampMs: number
  isRecording: boolean
  recordingFile?: string
  action?: DialogBreakAction
  audioGap?: DialogAudioGap
}

/** Who spoke in a dialog segment. */
export type DialogSide = 'me' | 'remote'

/**
 * What a dialog session listened to: both sides apart, or the computer sound
 * alone.
 */
export type DialogSource = 'microphoneAndSystem' | 'system'

/** Summary of a saved dialog returned by `list_dialogs`. */
export type DialogSummary = {
  id: string
  title: string
  /** Short excerpt of the recognized speech for list display. */
  preview: string
  startedAt: number
  updatedAt: number
  durationMs: number
  segmentCount: number
  source: DialogSource
  translationTargetLanguage?: string
  recordingCount: number
  hasIncompleteRecording?: boolean
}

/** Translation state of a recognized dialog segment. */
export type DialogTranslationState =
  'idle' | 'pending' | 'complete' | 'failed' | 'interrupted'

/**
 * The dialog history changed in storage: windows reload their list, and a
 * window viewing a deleted dialog clears it if idle.
 */
export type DialogsChangedEvent = {
  removedDialogIds: Array<string>
  isCleared: boolean
}

/** What the UI sends to add a text; id and time are assigned by the backend. */
export type EditorHistoryEntry = {
  /** Stable identity of a live input; only unfinished entries may be replaced. */
  id?: string | null
  text: string
  kind: EditorHistoryKind
  operation?: EditorHistoryOperation | null
  origin?: EditorHistoryOrigin | null
  instruction?: EditorHistoryInstruction | null
  profileId?: string | null
  pluginId?: string | null
  chatId?: string | null
  /** Why the input ended without being used, e.g. the user cancelled it. */
  failure?: EditorHistoryFailure | null
}

/** What went wrong with the AI transformation of a `Source` entry. */
export type EditorHistoryFailure = {
  kind: EditorHistoryFailureKind
  /** The error the user was shown, if any. */
  message?: string
}

/** Why an AI transformation of a `Source` entry produced no result. */
export type EditorHistoryFailureKind = 'error' | 'timeout' | 'cancelled'

/** The input modality of an AI prompt. */
export type EditorHistoryInputKind = 'typed' | 'voice'

/** The prompt or instruction for an AI transformation. */
export type EditorHistoryInstruction = {
  text: string
  inputKind: EditorHistoryInputKind
}

export type EditorHistoryItem = {
  id: string
  text: string
  kind: EditorHistoryKind
  operation?: EditorHistoryOperation
  /** Where the text came from; none for an entry without one. */
  origin?: EditorHistoryOrigin
  /** The prompt or instruction of a transformation. */
  instruction?: EditorHistoryInstruction
  /** Profile this operation ran under, if any. */
  profileId?: string
  /** The plugin that added a `Plugin` entry. */
  pluginId?: string
  /** The chat that keeps the conversation of a quick request answer. */
  chatId?: string
  commandName?: string
  /** Unix time in milliseconds. */
  createdAt: number
  /** What the AI turned a `Source` entry into. */
  result?: string
  /** The `result` of a `Source` entry was inserted into a window or copied. */
  isResultApplied?: boolean
  /**
   * Why the AI produced no `result` for a `Source` entry, or why a `Draft` was
   * left unfinished.
   */
  failure?: EditorHistoryFailure
}

/** Why a text got into the editor history. */
export type EditorHistoryKind = 'output' | 'draft' | 'transcript' | 'source'

/** The AI transformation a `Source` entry was taken before. */
export type EditorHistoryOperation =
  | 'aiTask'
  | 'translation'
  | 'correction'
  | 'styling'
  | 'transformation'
  | 'voiceCorrection'

/**
 * Where the text came from: where the user typed or dictated it, or the quick
 * request whose answer was inserted or copied.
 */
export type EditorHistoryOrigin =
  | 'editor'
  | 'quickInput'
  | 'voice'
  | 'quickAiRequest'
  | 'listen'
  | 'commandRun'
  | 'externalRun'
  | 'quietRun'
  | 'plugin'

/** A text handed over to the editor of the main window. */
export type EditorTransfer = {
  text?: string | null
  /** The text before an AI transformation, for the editor history. */
  sourceText?: string | null
}

export type ExternalJob = {
  id: string
  commandId: string
  state: ExternalJobState
  output?: string
  error?: string
  code?: string
}

export type ExternalJobState =
  'accepted' | 'running' | 'succeeded' | 'failed' | 'cancelled'

/** Control events. Body chunks travel as raw bytes between `Head` and `End`. */
export type FetchEvent =
  | {
      type: 'head'
      status: number
      statusText: string
      headers: Array<[string, string]>
    }
  | { type: 'end' }
  | { type: 'error'; message: string }

export type FetchPurpose = 'chat-image' | 'webhook'

export type FetchRequest = {
  method: string
  url: string
  headers?: Array<[string, string]>
  /** Base64: the IPC arguments are JSON, and the body may be audio. */
  body?: string | null
  /** A request of the app itself rather than of an AI provider. */
  purpose?: FetchPurpose | null
  /**
   * The values of secret variables to put into the URL of a webhook, see
   * `request::fill_url_secrets`.
   */
  urlSecrets?: Array<SecretMarker>
  /**
   * The values of secret variables to put into the body of a webhook, see
   * `request::fill_body_secrets`.
   */
  bodySecrets?: Array<SecretMarker>
}

export type HotkeyApplyRequest = {
  /** The hotkey id, e.g. a mode or `selectionCorrection`. */
  mode: string
  shortcut: string
}

export type HotkeyApplyResult = {
  status: HotkeyApplyStatus
  externalCommand?: string
  message?: string
}

export type HotkeyApplyStatus = 'ready' | 'conflict' | 'external'

export type HotkeyProviderInfo = {
  provider: HotkeyProviderKind
  canConfigure: boolean
  /** Only external bindings report something per action: their command. */
  actions: { [key in string]: HotkeyApplyResult }
  /** The shortcuts the desktop bound through the portal, in its own words. */
  systemTriggers: { [key in string]: string }
  /**
   * The portal session is bound, so `system_triggers` is what the desktop has,
   * not what it has not reported yet
   */
  registered: boolean
  /** The default shortcut of every hotkey id on this platform */
  defaults: { [key in string]: string }
  /** The shell line that runs each hotkey id, as `tyco-ctl --help` spells it */
  commands: { [key in string]: string }
  platform: 'linux' | 'windows' | 'macos'
}

/**
 * What binds the hotkeys: the desktop portal, the global shortcut API of the
 * system, or the user in the desktop settings with `tyco-ctl`.
 */
export type HotkeyProviderKind = 'portal' | 'global-shortcut' | 'external'

/**
 * How freely the `http_request` tool reaches one kind of destination: not at
 * all, after a question, or without one. Nobody answers in a command, so there
 * `Ask` counts as `Off`.
 */
export type HttpAccess = 'off' | 'ask' | 'allow'

/**
 * The network access of `http_request`, by kind of destination; the defaults of
 * the context when unset, see `ai_tools::http_policy`.
 */
export type HttpAccessSettings = {
  internetHttps?: HttpAccess
  internetHttp?: HttpAccess
  /** Device-local: kept in `tools.httpLocal` of this device. */
  localNetwork?: HttpAccess
  /** Device-local: kept in `tools.httpLocal` of this device. */
  loopback?: HttpAccess
}

/**
 * What `http_request` may reach in an AI command (`operationConfig.http`). The
 * device part, `tools.httpLocal.commands`, holds the local destinations only,
 * as an `HttpSettings` without variables.
 */
export type HttpCommandSettings = {
  access: HttpAccessSettings
  secretVariables: Array<HttpSecretGrant>
}

/** What methods an HTTP origin approval covers. */
export type HttpOriginAccess = 'read' | 'write'

/**
 * A remembered HTTP approval for one origin: method level and/or secret
 * variables.
 */
export type HttpOriginApproval = {
  origin: string
  addressClass: AddressClass
  /**
   * Absent when only a secret binding was remembered while the network row is
   * `allow`.
   */
  access?: HttpOriginAccess
  /** Secret variables (by variable id) allowed for this origin. */
  secretVariableIds?: Array<string>
}

/** What the approval card shows of a prepared request. */
export type HttpPreparedInfo = {
  /** The single-use handle `execute` takes. */
  handle: string
  method: string
  url: string
  origin: string
  addressClass: AddressClass
  isEncrypted: boolean
  /**
   * As sent, sensitive values obscured; a header with a secret variable shows
   * its `{{var:NAME}}` instead of the value.
   */
  headers: Array<[string, string]>
  bodyPreview?: string
  bodyBytes: number
  /** The secret variables the headers send. */
  secretVariables: Array<string>
}

/**
 * A secret variable an AI command gives out, with the only origin its value
 * goes to: nobody is asked in a command, so the grant names the site.
 */
export type HttpSecretGrant = {
  variableId: string
  /** `scheme://host[:port]`. */
  origin: string
}

/**
 * What `http_request` may reach in a profile: the network access and an
 * optional filter of secret variables. The device part, `tools.httpLocal`,
 * holds the local destinations and device-local HTTP approvals only.
 */
export type HttpSettings = {
  access: HttpAccessSettings
  /**
   * Optional filter of secret variables the model may put into a header as
   * `{{var:NAME}}`. When absent, every secret variable is offered by name and
   * bound to an origin upon approval in chat. Kept in the shared part only.
   */
  pickedSecretVariableIds?: Array<string>
  /**
   * Device-local remembered HTTP approvals (`private`/`loopback` origins). Kept
   * only in `tools.httpLocal.profiles.<id>`.
   */
  chatApprovals?: Array<HttpOriginApproval>
}

/** The response as the model reads it. */
export type HttpToolOutput = {
  status: number
  statusText: string
  headers: { [key in string]: string }
  /** The text, cut to the output limit; absent for a binary body. */
  body?: string
  isTruncated: boolean
  /** The bytes read, at most the response cap. */
  bodyBytes: number
  contentType?: string
  isBinary: boolean
  /**
   * The response came with a secret variable or from this computer or the local
   * network: it may hold personal data.
   */
  isSensitive: boolean
}

/** A call as the model makes it. */
export type HttpToolRequest = {
  method: string
  url: string
  /**
   * A value may hold `{{var:NAME}}` of a secret variable granted here for the
   * request's origin; Tyco puts the value in.
   */
  headers?: { [key in string]: string }
  /** A JSON body; an explicit `null` is the body `null`, not none. */
  json?: unknown
  body?: string
  timeoutSeconds?: number
}

/**
 * Part of the window, in logical pixels from its top left corner, that takes
 * pointer input.
 */
export type InputRegion = {
  x: number
  y: number
  width: number
  height: number
}

export type InstalledPlugin = {
  manifest: PluginManifest
  /** Where `plugin://` serves the module from. */
  modulePath: string
  /** The version the last installation replaced can be restored. */
  hasPreviousVersion: boolean
}

export type JobCompletion = {
  success: boolean
  cancelled?: boolean
  output?: string | null
  message?: string | null
  code?: string | null
}

/** What presses the paste and copy keys in other windows. */
export type KeySender = 'ydotool' | 'portal' | 'system'

export type KeysState = 'ready' | 'needsPermission' | 'unavailable'

/**
 * Where a moved entity landed: its id in the destination workspace, which is
 * the old one unless that was taken there.
 */
export type MovedEntity = { id: string }

/** What the main window opens its chat with. */
export type OpenMainChatEvent = {
  attachment?: ChatAttachment | null
  question?: string | null
  autoSend: boolean
  profileId?: string
  chatId?: string
  newChat?: boolean
  screenshot?: ChatImage
}

/** A tool as the webview registry describes it, see `set_operation_catalog`. */
export type OperationCatalogEntry = {
  id: string
  input: OperationCatalogInput
  available: boolean
  /** Why it is not available, already translated. */
  reason?: string | null
  inputSchema?: Record<string, unknown>
  commandInputs: { [key in string]: CommandInputDescription }
  canRunQuietly?: boolean
}

/** How a command of a tool gets its input from a text. */
export type OperationCatalogInput = 'none' | 'text' | 'parsed' | 'structured'

/** What a picked package would install, for the user to confirm. */
export type PluginPackagePreview = {
  /** What `install_plugin_package` takes to install this package. */
  inspectionId: string
  manifest: PluginManifest
}

/**
 * Narrow permissions remembered from chat approvals ("Always allow") for this
 * profile. Synced with the profile: covers public HTTP origins and leak
 * targets.
 */
export type ProfileChatApprovals = {
  /** Remembered HTTP approvals for public origins. */
  http?: Array<HttpOriginApproval>
  /** Remembered leak targets (e.g. `host:docs.rs`, `core:web:web_search`). */
  leakTargets?: Array<string>
}

/**
 * How freely a profile's chat may change its own `workspace/` files. Defaults
 * to `readAndCreate`: reading and creating new files run freely, while
 * overwriting, editing, moving and deleting ask.
 */
export type ProfileFilesAccess = 'readAndCreate' | 'write' | 'full'

/** The change applied to a profile memory file. */
export type ProfileMemoryChange = {
  file: string
  before?: string
  after: string
}

/** What a change of a memory file was, as the journal names it. */
export type ProfileMemoryChangeKind =
  | 'add'
  | 'replace'
  | 'rewrite'
  | 'compact'
  | 'edit'
  | 'undo'
  | 'delete'
  | 'forget'

/** One change of the memory journal. */
export type ProfileMemoryJournalEntry = {
  /** The journal file the entry is in. */
  journalFile: string
  timestampMs: number
  kind: ProfileMemoryChangeKind
  /** The memory file that changed. */
  file: string
  chatId?: string
  added: Array<string>
  removed: Array<string>
}

/** A file of the memory journal: one device, one month. */
export type ProfileMemoryJournalFile = {
  file: string
  bytes: number
  updatedAt: number
}

/** The memory mode of a profile. */
export type ProfileMemoryMode = 'auto' | 'read-only' | 'off'

/** A line matching a memory text search. */
export type ProfileMemorySearchResult = {
  file: string
  lineNumber: number
  text: string
}

/** Summary of a memory file or topic in a profile's memory. */
export type ProfileMemoryTopic = {
  file: string
  title: string
  description?: string
  bytes: number
  /** The length of the file in characters, what the size limits count. */
  characters: number
  updatedAt: number
}

/** The root instruction of a profile with its revision, empty for no file. */
export type ProfileSoul = { content: string; revision: string }

/**
 * The tools a profile's chat may use, as the differences from the defaults: the
 * `core`, `plugin` and `commands` sources are on, `mcp` servers are picked,
 * every command is offered unless the profile picks some; a tool's policy comes
 * from its MCP annotations. See `dev_docs/architecture.md`.
 */
export type ProfileToolSettings = {
  /** By source key, `<kind>:<id>`. */
  sources: { [key in string]: ToolSourceSettings }
  /** By tool key, `<kind>:<id>:<tool>`. */
  tools: { [key in string]: ToolState }
  /**
   * The only commands the profile's chat may run; all of them when unset, so a
   * new command is offered too.
   */
  pickedCommandIds?: Array<string>
}

export type ProjectAccessMode = 'allow' | 'ask' | 'deny'

/** The result of a conversion. */
export type ProjectConversion = {
  /** The revision of the new description. */
  revision: string
  /**
   * The project was converted and its files are in the new place, but some
   * could not be removed from the old one.
   */
  isSourceLeft: boolean
}

export type ProjectPermission = {
  read: ProjectAccessMode
  write: ProjectAccessMode
  /** Never freer than `write`: the stricter of the two applies. */
  delete: ProjectAccessMode
}

/**
 * What converting a project would transfer, for the settings to show before
 * anything changes.
 */
export type ProjectTransferPreview = {
  /**
   * The files that would be transferred: those of the workspace folder of an
   * internal project, or of the folder of an external one on this device.
   */
  files: TreeSummary
  /** Names of the project that the destination holds already. */
  takenNames: Array<string>
  /** The files go to another disk: they are copied byte by byte. */
  isOtherDisk: boolean
  /** Other projects of this device, in any workspace, with overlapping folders. */
  sharedFolderCount: number
}

export type QuietRunEvent = {
  jobId: string
  commandName: string
  state: ExternalJobState
  startedAt: number | null
  error?: string
  code?: string
  historyId?: string
}

export type QuietRunLabels = {
  accepted: string
  stop: string
  running: string
  succeeded: string
  failed: string
  cancelled: string
}

export type ScreenshotAreaSelection = {
  /** Echoed by `confirm_screenshot_crop` / `cancel_screenshot_crop`. */
  selectionId: number
  imageId: string
  /** How the bytes of `image_id` are encoded */
  mediaType: ScreenshotPreviewMediaType
  screenX: number
  screenY: number
  width: number
  height: number
  scaleFactor: number
}

export type ScreenshotCaptureMode = 'screen' | 'area'

/** The encoding of the frozen image the area selector shows. */
export type ScreenshotPreviewMediaType = 'image/png'

/** A request of the webview to run a saved script. */
export type ScriptActionRequest = {
  /**
   * The saved command to run; its shell command, working directory and timeout
   * are read from the config, see `user_config::script_command`.
   */
  commandId: string
  text: string
  selectionText?: string | null
  captureOutput: boolean
  logOutput: boolean
  /** Lets `cancel_script_action` stop the command. */
  runId?: string | null
  /** A caller may pin the settings it used to prepare the input. */
  expectedConfig?: Record<string, unknown>
}

export type ScriptExecutionResult = {
  success: boolean
  exitCode: number | null
  stdout: string
  stderr: string
  /**
   * The command was started detached and is not waited for, see
   * `ScriptRequest::is_detached`.
   */
  detached: boolean
}

/**
 * Where the value of a secret goes into the URL or the body: the webview writes
 * a marker it made up for this request, which the text of the request cannot
 * guess, in place of the value.
 */
export type SecretMarker = {
  marker: string
  secretId: string
  /** The marker stands inside a JSON string: the value is escaped for it. */
  isJson: boolean
}

/**
 * What the webview may know about a secret: that it exists, where it goes, and
 * whether its value can be read now.
 */
export type SecretStatus = {
  origins: Array<string>
  /** False while the vault holding the value is locked or unreachable. */
  available: boolean
  /** Opaque version of a secret variable, independent of its value. */
  revision?: string | null
}

export type SelectionCancelEvent = { runId: number }

export type SelectionFinishStatus =
  | 'pasted'
  | 'clipboard'
  | 'selectionChanged'
  | 'unverifiedSelection'
  | 'terminal'
  | 'restored'
  | 'stale'

export type SelectionRunError = { code: SelectionRunErrorCode; message: string }

export type SelectionRunErrorCode =
  'noTarget' | 'noSelection' | 'capture' | 'unsupported'

/** Sent to the webview: the text to transform, or why there is none. */
export type SelectionRunEvent = {
  runId: number
  action: string
  text?: string
  error?: SelectionRunError
  /** The quick window does not receive config changes made elsewhere. */
  userConfig: UserConfig
}

export type SessionState = {
  lastChatId: string | null
  /** The chat last opened in each profile, by profile id. */
  lastProfileChatIds: { [key in string]: string }
  /** Languages picked from the full list in the translate menu, newest first. */
  recentTranslateLanguages: Array<string>
  /**
   * Source languages picked from the full list in the translate menu, newest
   * first.
   */
  recentTranslateSourceLanguages: Array<string>
}

export type SessionStatePatch = Partial<SessionState>

/**
 * The fields another device changed too, where the save of this one won; the
 * version of the other device is kept in the recovery folder.
 */
export type SettingsConflictEvent = { paths: Array<string> }

/** Control events. Binary frames travel as raw bytes. */
export type SocketEvent =
  | { type: 'open' }
  | { type: 'message'; data: string }
  | { type: 'close'; code: number; reason: string }
  | { type: 'error'; message: string }

export type SocketFrameMeta = {
  /** The socket the frame is for. */
  id: number
}

export type SocketRequest = {
  url: string
  headers?: Array<[string, string]>
  protocols?: Array<string>
}

export type StatusOverlayKind = 'pending' | 'success' | 'info' | 'error'

export type StatusOverlayRequest = {
  kind: StatusOverlayKind
  text: string
  /**
   * Shows a hidden bubble only after this delay, so quick work finishes without
   * anything flashing on the screen.
   */
  delayMs?: number
  hideAfterMs?: number | null
  /**
   * Updates a visible bubble, but neither shows a hidden one nor lets a pending
   * delay run out.
   */
  onlyIfVisible?: boolean
}

/** Files of the app that changed on disk, outside this window or in it. */
export type StorageChangedEvent = {
  /** Paths relative to the data folder, with `/`. */
  paths: Array<string>
  /** Files of the workspaces, each with its workspace. */
  workspaceChanges: Array<WorkspaceChange>
}

export type StorageInfo = {
  /** The system folders of the app; the user data folder is `user_data`. */
  locations: Array<StorageLocation>
  userData: UserDataState
}

/**
 * What a storage location holds: the user data folder (settings, history,
 * chats, plugins), the files of this device (device settings, key list), and
 * the system folders of the app.
 */
export type StorageKind = 'user' | 'device' | 'state' | 'cache' | 'logs'

/**
 * A directory the app keeps files in, with everything it holds: the platform
 * may put several kinds into one directory.
 */
export type StorageLocation = { kinds: Array<StorageKind>; path: string }

/** A button of the strip, done by the main window. */
export type SubtitlesAction = 'stop' | 'expand'

/** What the strip knows when it loads. */
export type SubtitlesSnapshot = {
  view?: SubtitlesView | null
  /**
   * The compositor holds the strip at the bottom of the screen: it cannot be
   * moved, and only its buttons take the pointer.
   */
  isAnchored: boolean
}

/** What the strip shows, put into words by the main window. */
export type SubtitlesView = {
  /** The latest words large: the translation, or the original without one. */
  mainText: string
  /** The language of `main_text` when it is the translation. */
  mainLang?: string | null
  /** Words that still wait for their translation, dimmed after it. */
  pendingText: string
  /** The original small under the translation. */
  secondaryText: string
  /** Shown while nothing was said yet. */
  placeholder: string
  errorText: string
  isActive: boolean
  stopLabel: string
  expandLabel: string
  /**
   * When the running session began recording to a file, in Unix milliseconds;
   * none: it is not recorded.
   */
  recordingStartedAt?: number | null
  recordingLabel: string
}

export type SystemInfo = {
  /**
   * The system as people name it, e.g. `Linux (Fedora Linux 44)` or `Windows
   * 11`.
   */
  os: string
  /** The processor architecture, e.g. `x86_64`. */
  arch: string
  /** The window system on Linux, `x11` or `wayland`; `None` elsewhere. */
  displayServer: string | null
  /**
   * The desktop environment on Linux as the session names it, e.g. `KDE`,
   * `XFCE` or `ubuntu:GNOME`.
   */
  desktop: string | null
}

/** How Tyco finds the window to insert into. */
export type TargetTracking = 'tracked' | 'focusReturn'

/** Why keys cannot be pressed, for the settings to tell how to fix it. */
export type TextInsertionProblem =
  | 'unsupportedSession'
  | 'ydotoolMissing'
  | 'ydotoolOutdated'
  | 'ydotooldNotRunning'
  | 'portalUnavailable'
  | 'accessibilityDenied'

export type TextInsertionStatus = {
  /** What presses the keys; none when nothing can. */
  keySender?: KeySender
  keys: KeysState
  problem?: TextInsertionProblem
  /** What the system reported, in English. */
  detail?: string
  target: TargetTracking
  /**
   * Clipboard tools the session needs and lacks, e.g. `wl-copy`: without them
   * nothing can be inserted or captured.
   */
  missingClipboardTools: Array<string>
}

/** Where a tool call comes from. */
export type ToolCallContext =
  | { kind: 'askAi' }
  | { kind: 'profile'; profileId: string }
  | { kind: 'aiCommand'; commandId: string }
  | { kind: 'profileCommand'; profileId: string; commandId: string }

/** Whether a tool source is switched on. */
export type ToolSourceSettings = { isEnabled: boolean }

/**
 * The state of one tool in a profile: off (the model does not see it), asking
 * before each call, or allowed.
 */
export type ToolState = 'off' | 'ask' | 'allow'

/** What a tree holds, for the settings to show before a transfer. */
export type TreeSummary = {
  /** Files, links counted as files. */
  fileCount: number
  totalBytes: number
  /** A `.git` folder anywhere in the tree. */
  hasGit: boolean
  /** Links that lead out of the tree or nowhere, relative to it with `/`. */
  outsideLinks: Array<string>
}

/**
 * How `relocate_user_data` changes the user data folder; the user says it, the
 * backend never guesses it from what a folder holds.
 */
export type UserDataRelocationMode =
  'move' | 'create' | 'connect' | 'useDefault'

/**
 * Where the user data folder is and whether it can be used, and the device it
 * is used on; fixed for the life of the process, as changing the folder
 * restarts the app.
 */
export type UserDataState = {
  /**
   * Marker identity of the main workspace; absent while the data folder is
   * unavailable.
   */
  mainWorkspaceId?: string
  path: string
  /** The folder the data is in when the user has chosen none. */
  defaultPath: string
  isDefault: boolean
  status: UserDataStatus
  /**
   * Other users may write into the folder or its parent, and so change the
   * commands this app runs (checked on Linux only).
   */
  isWritableByOthers: boolean
  /** The id of this device, the built-in variable `TYCO_DEVICE_ID`. */
  deviceId: string
  /** The platform of this device: a command limited to others does not run. */
  platform: 'linux' | 'windows' | 'macos'
}

/** Whether the user data folder can be used. */
export type UserDataStatus =
  'connected' | 'notInitialized' | 'notConnected' | 'newerFormat'

export type UserDataTarget = {
  path: string
  /** The default folder of the platform. */
  isDefault: boolean
  /** Whether the folder is on another disk / filesystem than the current one. */
  isOtherDisk: boolean
  contents: UserDataTargetKind
}

/** What a folder the user data may go to holds. */
export type UserDataTargetKind =
  | { kind: 'current' }
  | { kind: 'empty' }
  | { kind: 'userData'; formatVersion: number; isSupported: boolean }
  | { kind: 'unfinished' }
  | { kind: 'occupied'; subfolderPath: string }
  | { kind: 'forbidden' }

/** Whether the system credential store can be reached. */
export type VaultState = 'available' | 'unavailable'

export type VoiceAudioLevelPayload = {
  sessionId: number
  isCapturing: boolean
  level: number
  peak: number
  /** The level of each channel of a capture of several, in their order. */
  channels?: Array<number>
}

/** Control messages on the audio channel; the audio itself goes as raw bytes. */
export type VoiceCaptureEvent =
  | { type: 'end' }
  | { type: 'superseded' }
  | {
      type: 'error'
      message: string
      /** What failed, so that the user is told the right cause. */
      kind: CaptureFailureKind
    }
  | { type: 'sourceStatus'; isWaiting: boolean }
  | { type: 'sourceLost'; source: CaptureSource }
  | { type: 'playbackPartial' }
  | { type: 'recordingFailed'; message: string }
  | { type: 'recordingGap' }
  | { type: 'microphoneFailed'; message: string }
  | { type: 'microphoneRestored' }
  | { type: 'inputSilent' }

export type VoiceCaptureInfo = {
  /** Rate of the PCM16 chunks that follow. */
  sampleRate: number
  /**
   * How many interleaved channels the chunks hold: 2 for a dialog with the
   * microphone (the microphone, then the computer sound), else 1.
   */
  channels: number
  /** What `stop_capture` takes to stop this capture and no other. */
  sessionId: number
  /**
   * The file name of the call recording, when it was asked for; see
   * `storage::recordings`.
   */
  recordingFile?: string
}

export type WebSearchResultItem = {
  title: string
  url: string
  description: string
  content?: string
}

/** Where a window is and how large, in physical pixels of the desktop. */
export type WindowGeometry = {
  x: number
  y: number
  width: number
  height: number
}

/** How the quick window is placed. Its base size is independent of the profile. */
export type WindowProfile = 'panel' | 'sheet'

/** A file of a workspace that changed. */
export type WorkspaceChange = {
  /** The workspace part of references: empty for the main workspace. */
  workspaceId: string
  /** Relative to the root of the workspace, with `/`. */
  path: string
}

/**
 * The chat history of a workspace's profiles, kept by the workspace alone: a
 * missing field takes its default, saving chats forever with their quick
 * requests.
 */
export type WorkspaceChatHistory = {
  storage?: WorkspaceHistoryStorage
  /** 0 keeps the chats forever. */
  retentionDays?: number
  /** Quick requests to the profiles are saved with the chats. */
  isQuickRequestSavingEnabled?: boolean
}

export type WorkspaceFolder = { path: string; kind: WorkspaceFolderKind }

/** What a folder offered for a workspace holds. */
export type WorkspaceFolderKind =
  | { kind: 'workspace'; name: string }
  | { kind: 'empty' }
  | { kind: 'occupied'; subfolder: string }
  | { kind: 'duplicate' }
  | { kind: 'nested'; message: string }

/** Where new chats of a workspace's profiles are kept. */
export type WorkspaceHistoryStorage = 'session' | 'disk'

/** A workspace as the settings show it. */
export type WorkspaceInfo = {
  /**
   * The workspace part of the references of its profiles and projects; empty
   * for the main workspace.
   */
  workspaceId: string
  name: string
  path: string
  isMain: boolean
  status: WorkspaceStatus
  /** Others may write to it: its profiles run the commands of this device. */
  isWritableByOthers: boolean
  /** The chat history settings of its profiles; empty when not connected. */
  chatHistory: WorkspaceChatHistory
}

/** Where an attached workspace stands on this device. */
export type WorkspaceStatus = 'connected' | 'notConnected' | 'newer'

/** Every code a failed desktop command reports. */
export const DESKTOP_ERROR_CODES = [
  'operationFailed',
  'pasteClipboardFallback',
  'configConflict',
  'serviceUnavailable',
  'busy',
  'captureBusy',
  'permissionDenied',
  'resourceLimit',
  'invalidInput',
  'notFound',
  'fileTooLarge',
  'unsupportedConfig',
  'userDataUnavailable',
  'variableNotSet',
  'workspaceUnavailable',
  'projectUnavailable',
  'stale',
  'alreadyExists',
  'staleRevision',
  'runtimeError',
  'ioError',
  'invalidData',
] as const satisfies readonly DesktopErrorCode[]

/** The payload of every event the backend sends to the webviews. */
export interface DesktopEventPayloads {
  'app://quit-requested': number
  'app://quit-cancelled': null
  'app://storage-changed': StorageChangedEvent
  'app://plugins-changed': null
  'app://secrets-changed': null
  'app://state-changed': DesktopSnapshot
  'app://hotkeys-changed': null
  'app://open-transferred-chat': ChatTransfer
  'app://screenshot-failed': DesktopErrorCode
  'app://screenshot-select-area': ScreenshotAreaSelection
  'app://screenshot-select-area-closed': null
  'app://open-main-chat': OpenMainChatEvent
  'app://open-main-editor': EditorTransfer
  'app://chats-changed': ChatsChangedEvent
  'app://dialogs-changed': DialogsChangedEvent
  'app://editor-history-changed': null
  'app://settings-conflict': SettingsConflictEvent
  'app://main-window-closed': null
  'app://activation-metrics-start': ActivationMetricsRequest
  'app://activation-metrics-collect': ActivationMetricsRequest
  'app://voice-finish': number
  'app://action-page-turn': ActionPageTurnEvent
  'app://voice-release': number
  'app://voice-audio-level': VoiceAudioLevelPayload
  'app://selection-run': SelectionRunEvent
  'app://selection-cancel': SelectionCancelEvent
  'app://command-run-rejected': CommandRunRejectedEvent
  'app://quiet-run-changed': QuietRunEvent
  'app://external-job-cancel': string
  'app://end-visible-work': number
  'app://subtitles-changed': SubtitlesView
  'app://subtitles-action-requested': SubtitlesAction
  'app://subtitles-hidden': WindowGeometry | null
  'app://billing-auth-changed': BillingAuthStatus
}
