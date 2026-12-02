import type { InputConfigItem } from './config.js'
import type { ChatToolAnnotations, EditorInputSnapshot } from './plugin.js'

export type CommandRunSource =
  'menu' | 'toolbar' | 'launcher' | 'voice' | 'external' | 'chat' | 'selection'
export type CommandOutputAction =
  'none' | 'showMenu' | 'insertIntoWindow' | 'copyToClipboard'

/**
 * A JSON Schema as MCP tools describe their input; only the parts the app
 * checks are typed
 */
export interface JsonSchema {
  type?: 'object' | 'string' | 'number' | 'integer' | 'boolean' | 'array'
  properties?: Record<string, JsonSchema>
  required?: readonly string[]
  items?: JsonSchema
  enum?: readonly unknown[]
  description?: string
  [key: string]: unknown
}

/** The input of a tool that takes nothing */
export const NO_INPUT_SCHEMA: JsonSchema = { type: 'object', properties: {} }

/** The input of a tool that takes the text as it is */
export const TEXT_INPUT_SCHEMA: JsonSchema = {
  type: 'object',
  properties: { text: { type: 'string' } },
  required: ['text'],
}

/**
 * How a command gets its input from a text: none, the text as it is, or the
 * text parsed by the tool or the LLM
 */
export type OperationInputKind = 'none' | 'text' | 'parsed'

export interface OperationParseContext {
  config: Record<string, unknown>
  /** Dictation language of the text, if known */
  language?: string
  now: Date
  signal: AbortSignal
  /** Absent when no LLM is configured; the parser must then work without it */
  llm?: {
    /** Fills `schema` from `text` with structured output */
    extract(
      text: string,
      schema: JsonSchema,
      instructions?: string
    ): Promise<Record<string, unknown>>
  }
}

export type ParseResult =
  | { ok: true; input: Record<string, unknown>; summary?: string }
  | { ok: false; messageKey?: string; message?: string }

/** The command a tool is called for; absent for a toolbar button */
export interface OperationCallCommand {
  id: string
  name: string
  isOutputLogged: boolean
}

export interface OperationCallContext {
  selectionText: string
}

export interface OperationCall {
  input: Record<string, unknown>
  /** `operationConfig` of the command over the plugin settings */
  config: Record<string, unknown>
  /** Where the call came from */
  source: CommandRunSource
  /** The operation runs without user interaction or desktop UI. */
  isQuiet?: boolean
  /** Present when the toolbar captured the input from the editor. */
  editorSnapshot?: EditorInputSnapshot
  signal: AbortSignal
  command?: OperationCallCommand
  /** Context captured at invocation time, such as selected text. */
  context?: OperationCallContext
  /** The output is used: it is not enough to start a long script and leave */
  isOutputRequested: boolean
  /** Tells the caller which stage a long run is at, for it to show */
  onProgress?: (stage: string) => void
}

export interface OperationResult {
  ok: boolean
  /** The user cancelled the call; nothing is reported */
  cancelled?: boolean
  /** The toast kind; `success` or `error` by `ok` when absent */
  level?: 'info' | 'warn' | 'error' | 'success'
  /** Shown in the toast, translated, followed by `message` */
  messageKey?: string
  /** Plain text: the detail after `messageKey`, or the whole message */
  message?: string
  /**
   * Text output: handled by the invocation context, logged, or returned to the
   * caller
   */
  content?: string
  /**
   * Facts about the output for a caller that shows them, e.g. the provider of a
   * translation; the rest ignore them
   */
  meta?: Record<string, unknown>
  /** The window stays open after a run without output, e.g. for the editor */
  keepWindow?: boolean
  /**
   * The run already changed something outside the app, e.g. wrote a file. The
   * result is then reported even when the call was cancelled meanwhile, without
   * its `content`.
   */
  isCommitted?: boolean
}

/** A problem with tool settings, shown where the user edits them. */
export interface OperationConfigIssue {
  /** A `local.*` key of the plugin or a common host key */
  messageKey: string
  params?: Record<string, string | number>
}

/** What a tool reports about settings while the user edits them. */
export interface OperationConfigPreview {
  issues?: OperationConfigIssue[]
  /** Sample output for these settings, shown as preformatted text */
  samples?: string[]
}

export interface CommandParameterOption {
  value: string
  label?: string
  labelKey?: string
  voiceAliases?: readonly string[]
  voiceAliasesKey?: string
}

export interface CommandParameterContext {
  config: Record<string, unknown>
  selectedParameters: Readonly<Record<string, string>>
  signal?: AbortSignal
}

export type ParameterResolveResult =
  | {
      matched: true
      value: string
      displayLabel?: string
      consumedText: string
    }
  | { matched: false }

export interface OperationCommandParameter {
  /** Key in command config and in `call.input` */
  name: string
  /** Description for LLM / external callers */
  description: string
  label?: string
  labelKey?: string
  placeholder?: string
  placeholderKey?: string
  required?: boolean
  /** Static list of selectable options with optional voice aliases */
  options?: readonly CommandParameterOption[]
  /** Optional dynamic options provider */
  getOptions?(
    context: CommandParameterContext
  ):
    | readonly CommandParameterOption[]
    | Promise<readonly CommandParameterOption[]>
  /** Optional custom voice parser for free-form parameter values */
  resolveValue?(
    tailText: string,
    context: CommandParameterContext
  ): ParameterResolveResult | Promise<ParameterResolveResult>
}

/** See `OperationDefinition.voiceSelectionRole` */
export type VoiceSelectionRole = 'text' | 'attach'

export interface OperationDefinition {
  /** Local to the plugin; the full id becomes `<pluginName>.<id>` */
  id: string
  labelKey?: string
  label?: string
  icon?: string
  /** Shown in the tool picker of a new command */
  descriptionKey?: string
  /**
   * Shown to the LLM, in English, like an MCP tool description. Used by the
   * chat and AI commands to understand what the tool does.
   */
  description: string
  /**
   * JSON Schema of the per-call input, as in MCP. Used by the chat and AI
   * commands to validate arguments.
   */
  inputSchema: JsonSchema
  /**
   * Optional MCP-style behavior hints used when commands built on this
   * operation are offered as chat tools. Checked against plugin capabilities;
   * ignored for third-party plugins.
   */
  annotations?: ChatToolAnnotations
  /**
   * Whether the tool may be offered to an LLM chat as a tool. Defaults to true
   * for text transformations. When false, the tool cannot be called directly by
   * the chat model.
   */
  canRunFromChat?: boolean
  /**
   * Opt in only when the operation works without changing focus, UI or
   * clipboard.
   */
  canRunQuietly?: boolean
  /**
   * Whether commands using this tool offer a per-platform filter in settings.
   * Defaults to false so cross-platform tools run on every OS.
   */
  canSelectPlatforms?: boolean
  /**
   * Turns the text from voice, the editor or an external call into an input
   * that matches `inputSchema`; needed only for a structured schema
   */
  parseText?(text: string, context: OperationParseContext): Promise<ParseResult>
  /** Rendered in the command editor, same format as plugin settings */
  configFields?: InputConfigItem[]
  /**
   * Whether the user can make commands of the operation in the command library.
   * An operation with `configFields` can unless it sets `false`: one called by
   * voice without a command (`voicePhrasesKey`) or from the toolbar gains
   * nothing from a command of its own
   */
  canCreateCommand?: boolean
  /**
   * What a new command of the tool does with its output; a tool that turns a
   * text into another one replaces the selection
   */
  defaultOutputAction?: CommandOutputAction
  /** Phrases suggested when the user creates a command for this tool */
  defaultPhrasesKey?: string
  /**
   * A `local.*` key of the phrases that call the operation by voice without a
   * command, separated by `;`; `{name}` marks where a parameter is spoken. The
   * phrases of every locale are recognized. The user turns the voice call on or
   * off and may replace the phrases in the plugin settings; absent, the
   * operation is spoken only through the commands the user makes of it
   */
  voicePhrasesKey?: string
  /**
   * What a voice call does with the selected text, also read as
   * `call.context.selectionText`: `text` runs on it in place of spoken text,
   * `attach` puts the spoken words after it; absent, the tool ignores it
   */
  voiceSelectionRole?: VoiceSelectionRole
  /**
   * Parameters that a command may leave to its caller (voice, chat, external).
   * Core handles step-by-step voice matching, tail discarding, and UI
   * selection.
   */
  commandParameters?: readonly OperationCommandParameter[]
  /**
   * Checks settings and shows sample output in plugin settings and the command
   * editor; it must not have side effects.
   */
  previewConfig?(
    config: Record<string, unknown>
  ): OperationConfigPreview | Promise<OperationConfigPreview>
  run(call: OperationCall): Promise<OperationResult>
}
