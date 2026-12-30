import {
  dynamicTool,
  jsonSchema,
  type ModelMessage,
  type ToolApproval,
  type ToolSet,
} from '@bozonx/ai-kit'
import type {
  AiAttachedFile,
  HttpOriginApproval,
  HttpPreparedInfo,
  ProfileMemoryMode,
  ProjectAccessMode,
  ToolAnnotations,
  ToolCallContext,
  ToolPolicy,
} from '@tyco/shared'
import type { CommandRunBudget } from '../operations/operation-types'
import type { JsonSchema } from '@tyco/plugin-sdk'

import { normalizeToolOutput, TOOL_OUTPUT_CHARACTERS } from './chat-tool-output'
import {
  chatToolApprovalKey,
  stricterAccess,
  type ChatToolPolicy,
} from './chat-tool-policy'
import { httpApprovalCoversLeakTarget } from './http-origin-approval'
import {
  canAskIn,
  isExplicitProfileToolAllow,
  isGrantedByCommand,
  isOpenWorldTool,
  toolApprovalTargetKey,
  toolStateIn,
  type ToolScope,
  type ToolSourceRef,
} from './tool-catalog'
import { MAX_TOOL_NAME_LENGTH } from './tool-name'

/**
 * Why a run nobody answers refuses a call that may carry personal data out, for
 * the model
 */
export const LEAK_DENIED_REASON =
  "This run already holds the user's personal data, and nobody can approve sending it out. This tool may be used after reading personal data only when it is granted to the command explicitly."

/** Names the AI providers accept for a tool */
const TOOL_NAME = new RegExp(`^[a-zA-Z0-9_-]{1,${MAX_TOOL_NAME_LENGTH}}$`)

export interface ChatToolExecuteOptions {
  signal: AbortSignal
  toolCallId: string
  /**
   * How much of the output the model is given: the tool's own limit, or less
   * when the turn's steps have used up most of the context. A tool that pages
   * its output fits a page into it
   */
  outputLimitCharacters: number
  /** Whether a previous tool result is already in the model's step input */
  hasToolResult?: (toolCallId: string) => boolean
  requiresApprovedPreview?: boolean
  noteKnownUrl?: (url: string) => void
  /** The result of this call holds personal data, e.g. a sensitive response */
  notePersonalData?: () => void
  /**
   * The result of this call holds untrusted content though the tool does not
   * always give it, e.g. project instructions before a file listing
   */
  noteUntrustedContent?: () => void
  /**
   * Drops the "allow in this chat" of this call's approval key, e.g. when it
   * was given for another destination than the call reached
   */
  forgetApproval?: () => void
}

/** What the user is shown of a call before deciding on it */
export type ChatToolPreview =
  | {
      kind: 'file-change'
      path: string
      /** Null for a file the call creates */
      before: string | null
      after: string
    }
  /** An HTTP request as Rust prepared it: what is sent is what is shown */
  | { kind: 'http-request'; request: HttpPreparedInfo }

/** How a call that asks may be answered besides "allow once" and "deny" */
export interface ChatToolApprovalChoices {
  /** "Allow in this chat" */
  canAllowSession: boolean
  /** "Allow all" of the calls of its step */
  canAllowBatch: boolean
  /** "Always allow", where the tool offers a target for it */
  canAllowAlways: boolean
}

/** One tool the model may call */
export interface ChatToolDefinition {
  /** Unique in a request; what the model calls the tool by */
  name: string
  /** Where the tool comes from; its settings decide whether it is offered */
  source: ToolSourceRef
  /**
   * The tool's name in the settings, unique in its source; the model's name
   * when absent. A command's is its id, say
   */
  catalogName?: string
  recipientRevision?: string
  /**
   * What the tool may do, as the MCP annotations: they set its default policy
   * and whether it may carry data out
   */
  annotations: ToolAnnotations
  /** The policy when the user set none, over the one of its annotations */
  defaultPolicy?: ToolPolicy
  /** A tool of a plugin that does not come with Tyco: it asks by default */
  isThirdParty?: boolean
  /** The plugin's permissions, shown when a call asks */
  capabilities?: readonly string[]
  /** The name of the plugin, MCP server or command, shown when a call asks */
  sourceLabel?: string
  /** The name the chat shows: an i18n key for a core tool */
  labelKey?: string
  /** The name the chat shows when it comes from a plugin or MCP server */
  label?: string
  /** An Iconify name shown next to the call */
  icon?: string
  /** Shown to the model, in English: what the tool does, when to use it */
  description: string
  inputSchema: JsonSchema
  /**
   * The access of one call, when it depends on the input — a path in a
   * read-only project, say. Never freer than the tool's policy
   */
  accessFor?(input: unknown): ProjectAccessMode | undefined
  /**
   * What "always allow" of a call raises besides the tool's policy, when its
   * input asks: the permission of the project a path is in, say. Undefined when
   * the call cannot be allowed for good
   */
  alwaysAllowTarget?(input: unknown): ChatToolAlwaysAllowTarget | undefined
  /**
   * Where a call may send data out, once the conversation holds personal data:
   * asked about once per target in a chat, even when allowed. An open-world
   * tool is a target of its own when absent; undefined for a call that sends
   * nothing new out, e.g. a page the conversation named
   */
  leakTarget?(
    input: unknown,
    isKnownUrl: (url: string) => boolean
  ): string | undefined
  /** Its calls bring personal data into the conversation: files, memory */
  readsPersonalData?: boolean
  /** Its output names URLs the model may then read, e.g. search results */
  givesKnownUrls?: boolean
  /**
   * Its output is written by somebody else — a web page, a command, a plugin —
   * and may try to steer the model
   */
  givesUntrustedContent?: boolean
  /**
   * Its calls change what outlives the chat, e.g. the memory: once the
   * conversation holds untrusted content they ask, even when allowed, so that a
   * page cannot plant instructions for the chats to come
   */
  asksAfterUntrustedContent?: boolean | ((input: unknown) => boolean)
  /**
   * Who wrote the untrusted content a call brings in, e.g. the origin of a
   * response: a call to that very source does not ask for its content alone
   */
  untrustedSource?(input: unknown): string | undefined
  /** Custom session approval check (e.g. structured HTTP origin rules) */
  isAllowedForSession?(input: unknown, policy: ChatToolPolicy): boolean
  /**
   * Whether the user explicitly approved this call/origin in the session (used
   * to skip `asksAfterUntrustedContent` when an origin was explicitly
   * approved)
   */
  isExplicitlyApprovedForSession?(
    input: unknown,
    policy: ChatToolPolicy
  ): boolean
  /** Structured HTTP origin approval to save on "allow in this chat" */
  sessionHttpApproval?(
    input: unknown,
    isAfterUntrustedContent: boolean
  ): HttpOriginApproval | undefined
  /** Drops a custom session approval (e.g. on HTTP addressClassChanged) */
  forgetSessionApproval?(input: unknown, policy: ChatToolPolicy): void
  /** How a call that asks may be answered; all of it when absent */
  approvalChoices?(
    input: unknown,
    policy: ChatToolPolicy
  ): ChatToolApprovalChoices
  /**
   * Whether a stored result brings personal data into the conversation, read
   * when a chat is reopened; `readsPersonalData` when absent
   */
  isPersonalResult?(output: string): boolean
  /**
   * Overrides the full session approval key for "allow in this chat" (e.g. a
   * shared key across all memory write tools). When absent, built from
   * `chatToolApprovalKey(toolName, approvalScope(input))`.
   */
  approvalKey?(input: unknown): string
  /**
   * What "allow in this session" covers besides the tool, e.g. the project a
   * path is in. The whole tool when absent
   */
  approvalScope?(input: unknown): string | undefined
  /**
   * An i18n key of what the user should know about a call that asks, e.g. that
   * the file may hold passwords
   */
  approvalNoticeKey?(input: unknown): string | undefined
  /**
   * Shown with the approval request; a failure only leaves it out, unless
   * `skipsApprovalOnPreviewError`
   */
  preview?(
    input: unknown,
    signal: AbortSignal,
    toolCallId?: string
  ): Promise<ChatToolPreview | undefined>
  /**
   * A failed `preview` means the call cannot run: the user is not asked, and
   * `execute` reports why without doing anything
   */
  skipsApprovalOnPreviewError?: boolean
  /** A call that asks must show a successful preview before it can run. */
  requiresPreviewForApproval?: boolean
  /**
   * The input the chat keeps once the call ran, e.g. without what the user
   * asked to forget; the input itself when absent
   */
  storedInput?(input: unknown): unknown
  /** How much of the output the model is given */
  outputLimitCharacters?: number
  /**
   * The call is the answer itself: once it ran, the turn ends without another
   * model step that would only repeat it in words
   */
  endsTurn?: boolean
  /**
   * Runs the call. A thrown error is reported to the model as the call's
   * failure, which it can react to
   */
  execute(input: unknown, options: ChatToolExecuteOptions): Promise<unknown>
}

/** What "always allow" of a call writes into the profile */
export type ChatToolAlwaysAllowTarget =
  /** The tool's policy becomes `allow` */
  | {
      kind: 'tool'
      source: ToolSourceRef
      toolName: string
      recipientRevision?: string
    }
  /** The project's permissions for these operations become `allow` */
  | {
      kind: 'project'
      projectId: string
      operations: readonly ('read' | 'write' | 'delete')[]
    }
  /** The profile's `workspace/` access rises to `write` or `full` */
  | { kind: 'profileFiles'; access: 'write' | 'full' }
  /** Remembered HTTP origin approval (shared for `public`, device for local) */
  | { kind: 'httpOrigin'; approval: HttpOriginApproval }
  /** Remembered leak target in `AiProfile.chatApprovals.leakTargets` */
  | { kind: 'leakTarget'; target: string }

/** What a request offers tools for */
export interface ChatToolContext {
  /** Null outside a profile chat */
  profileId: string | null
  modelId: string
  /** Where the tools are offered, which decides about each of them */
  scope: ToolScope
  getCurrentScope?: () => ToolScope
  commandBudget?: CommandRunBudget
  maxToolCalls?: number
  /** Where Rust is told the calls come from */
  callContext: ToolCallContext
  /** Profile long-term memory mode */
  memoryMode?: ProfileMemoryMode
  /** The originals attached to the conversation, by the names the model uses */
  attachedFiles?: readonly AiAttachedFile[]
  /**
   * How much the outputs of the turn's tools may add to the request in all;
   * unlimited when absent
   */
  outputBudgetCharacters?: number
}

/**
 * A source of tools: files, commands, MCP servers. Later phases add one each
 * without touching the registry
 */
export interface ChatToolProvider {
  id: string
  tools(
    context: ChatToolContext
  ): ChatToolDefinition[] | Promise<ChatToolDefinition[]>
  /**
   * What the model is told besides the tools' descriptions, e.g. the folders it
   * can reach. Asked after `tools`, with the same context, only when the
   * provider offered a tool
   */
  instructions?(context: ChatToolContext): string | undefined
}

/** The tools of one request, ready for the model */
export interface ChatToolSet {
  tools: ToolSet
  toolApproval: ToolApproval
  definitions: ReadonlyMap<string, ChatToolDefinition>
  /** The calls whose output was cut, so the chat can mark them */
  truncatedCallIds: ReadonlySet<string>
  /** Records the tool results present when the model begins a new step */
  noteModelStep?(messages: readonly ModelMessage[]): void
  /** What "allow in this session" of a call is remembered by */
  approvalKey(toolName: string, input: unknown): string
  /** Whether a call is already covered by session permissions */
  isApprovedForSession?(
    toolName: string,
    input: unknown,
    options?: { isAfterUntrustedContent?: boolean }
  ): boolean
  /** What the user is told of a call that asks, and may answer it with */
  approvalInfo(toolName: string, input: unknown): ChatToolApprovalInfo
  /** Added to the system instructions; absent when no provider has any */
  instructions?: string
}

/** What the user is shown of a call that asks */
export interface ChatToolApprovalInfo {
  /** What "allow in this chat" is remembered by */
  approvalKey: string
  source: ToolSourceRef
  annotations: ToolAnnotations
  capabilities?: readonly string[]
  sourceLabel?: string
  /**
   * The call asks only because the conversation holds personal data and it may
   * send it somewhere new; allowing it allows the target for the chat
   */
  leakTarget?: string
  /**
   * The call would ask about this target once it runs freely: allowing the call
   * for the chat or for good allows the target too
   */
  coveredLeakTarget?: string
  /**
   * The call asks only because it would keep something past the chat after the
   * conversation took in untrusted content
   */
  isAfterUntrustedContent?: boolean
  /**
   * What "always allow" raises, all of it, so that the call no longer asks;
   * absent when it cannot be offered
   */
  alwaysAllow?: readonly ChatToolAlwaysAllowTarget[]
  /** An i18n key of what the user should know about the call */
  noticeKey?: string
  /** Structured HTTP origin approval to save on "allow in this chat" */
  httpApproval?: HttpOriginApproval
  /** False when "allow in this chat" is not offered */
  canAllowSession?: false
  /** False when the call is not answered with the rest of its step */
  canAllowBatch?: false
}

export interface ChatToolRegistryDependencies {
  providers: () => readonly ChatToolProvider[]
  policy: ChatToolPolicy
  /** Logs a tool a provider described wrongly; the rest still work */
  warn?: (message: string) => void
}

/** What the catalog decides a definition by */
export const catalogToolOf = (tool: ChatToolDefinition) => ({
  source: tool.source,
  name: tool.catalogName ?? tool.name,
  annotations: tool.annotations,
  recipientRevision: tool.recipientRevision,
  ...(tool.defaultPolicy ? { defaultPolicy: tool.defaultPolicy } : {}),
  ...(tool.isThirdParty ? { isThirdParty: true } : {}),
})

export function createChatToolRegistry(deps: ChatToolRegistryDependencies) {
  /**
   * The tools the request may offer: those not off where they are offered. Null
   * when there are none, so that a chat without tools sends exactly what it
   * always did
   */
  async function resolve(
    context: ChatToolContext
  ): Promise<ChatToolSet | null> {
    const definitions = new Map<string, ChatToolDefinition>()
    const policies = new Map<string, ToolPolicy>()
    const instructions: string[] = []
    for (const provider of deps.providers()) {
      let isOffered = false
      for (const tool of await provider.tools(context)) {
        const state = toolStateIn(context.scope, catalogToolOf(tool))
        if (state === 'off') continue
        if (!TOOL_NAME.test(tool.name) || definitions.has(tool.name)) {
          deps.warn?.(`Chat tool "${tool.name}" of ${provider.id} is skipped`)
          continue
        }
        definitions.set(tool.name, tool)
        policies.set(tool.name, state)
        isOffered = true
      }
      const text = isOffered ? provider.instructions?.(context)?.trim() : ''
      if (text) instructions.push(text)
    }
    if (definitions.size === 0) return null

    const truncatedCallIds = new Set<string>()
    // Reserve before awaiting so parallel calls cannot spend the same budget.
    let remainingCharacters =
      context.outputBudgetCharacters ?? Number.POSITIVE_INFINITY
    const tools: ToolSet = {}
    const reservedCalls = new Set<string>()
    let executedCallCount = 0
    const awaitingPreview = new Set<string>()
    const reserveCall = (id: string) => {
      if (context.maxToolCalls === undefined || reservedCalls.has(id))
        return true
      if (reservedCalls.size >= context.maxToolCalls) return false
      reservedCalls.add(id)
      return true
    }
    const automaticCalls = new Set<string>()
    const automaticMemoryCalls = new Set<string>()
    const modelToolResults = new Set<string>()
    for (const tool of definitions.values()) {
      tools[tool.name] = dynamicTool({
        description: tool.description,
        inputSchema: jsonSchema(
          tool.inputSchema as Parameters<typeof jsonSchema>[0]
        ),
        execute: async (input, { abortSignal, toolCallId }) => {
          const current = currentStateOf(tool)
          const original = policies.get(tool.name)
          if (abortSignal?.aborted) throw abortSignal.reason
          if (context.maxToolCalls !== undefined) {
            if (
              !reserveCall(toolCallId) ||
              executedCallCount >= context.maxToolCalls
            )
              throw new Error('The tool call limit is reached')
            executedCallCount += 1
          }
          // a call that ran without asking runs only while it still would:
          // the tool's state, or the access of the call itself, may have
          // changed since it was approved
          if (
            current === 'off' ||
            (original === 'allow' &&
              current === 'ask' &&
              automaticCalls.has(toolCallId)) ||
            (automaticCalls.has(toolCallId) &&
              deps.policy.decide(
                approvalKey(tool.name, input),
                accessOf(tool, input),
                isAllowedForSessionOf(tool, input)
              ) !== 'approved')
          )
            throw new Error('The tool permissions changed during this turn')
          if (
            context.scope.kind === 'profileCommand' &&
            leakTargetOf(tool, input)
          )
            throw new Error(LEAK_DENIED_REASON)
          if (
            automaticMemoryCalls.has(toolCallId) &&
            asksForUntrustedContent(tool, input)
          )
            throw new Error(
              'External content requires approval before updating memory. Request approval again.'
            )
          const toolLimit = tool.outputLimitCharacters ?? TOOL_OUTPUT_CHARACTERS
          const limitCharacters = Math.max(
            0,
            Math.floor(Math.min(toolLimit, remainingCharacters))
          )
          remainingCharacters -= limitCharacters
          let usedCharacters = 0
          // the key the call was approved by: the tool may learn better while
          // it runs, e.g. the address class of an HTTP host
          const approvedKey = approvalKey(tool.name, input)
          try {
            const output = normalizeToolOutput(
              await tool.execute(input, {
                signal: abortSignal ?? new AbortController().signal,
                toolCallId,
                outputLimitCharacters: limitCharacters,
                hasToolResult: (id) => modelToolResults.has(id),
                requiresApprovedPreview: awaitingPreview.has(toolCallId),
                noteKnownUrl: deps.policy.noteKnownUrl,
                notePersonalData: deps.policy.notePersonalData,
                noteUntrustedContent: () => deps.policy.noteUntrustedContent(),
                forgetApproval: () => {
                  if (tool.forgetSessionApproval)
                    tool.forgetSessionApproval(input, deps.policy)
                  else deps.policy.forgetApproval(approvedKey)
                },
              }),
              limitCharacters
            )
            usedCharacters = output.text.length
            if (output.isTruncated) truncatedCallIds.add(toolCallId)
            if (tool.readsPersonalData) deps.policy.notePersonalData()
            if (tool.givesUntrustedContent)
              deps.policy.noteUntrustedContent(tool.untrustedSource?.(input))
            return output.text
          } finally {
            remainingCharacters += limitCharacters - usedCharacters
          }
        },
      })
    }

    const approvalKey = (toolName: string, input: unknown) => {
      const tool = definitions.get(toolName)
      if (tool?.approvalKey) return tool.approvalKey(input)
      return chatToolApprovalKey(
        tool?.recipientRevision
          ? `${toolName}:${tool.recipientRevision}`
          : toolName,
        tool?.approvalScope?.(input)
      )
    }

    /** The policy of the tool where it is offered */
    const currentScope = () => context.getCurrentScope?.() ?? context.scope
    const currentStateOf = (tool: ChatToolDefinition) =>
      toolStateIn(currentScope(), catalogToolOf(tool))

    const policyOf = (tool: ChatToolDefinition): ProjectAccessMode => {
      const state = currentStateOf(tool)
      return state === 'off' ? 'deny' : state
    }

    /** The call's access by the tool's policy and by its input */
    const accessOf = (tool: ChatToolDefinition, input: unknown) => {
      return stricterAccess(policyOf(tool), tool.accessFor?.(input) ?? 'allow')
    }

    /**
     * The target a call asks about because the conversation holds personal
     * data, and not once allowed in the chat. Where nobody can answer, such a
     * call is refused, unless the run was given the tool by name
     */
    const leakTargetOf = (tool: ChatToolDefinition, input: unknown) => {
      const scope = currentScope()
      if (
        !deps.policy.hasPersonalData() ||
        (!canAskIn(scope) && isGrantedByCommand(scope, catalogToolOf(tool)))
      )
        return undefined
      // An explicit `allow` in `AiProfile.tools` automatically covers a static
      // tool's own leak target (without duplicating it in `chatApprovals`).
      if (
        !tool.leakTarget &&
        isExplicitProfileToolAllow(scope, catalogToolOf(tool))
      )
        return undefined
      const target = tool.leakTarget
        ? tool.leakTarget(input, deps.policy.isKnownUrl)
        : isOpenWorldTool(tool.annotations)
          ? toolApprovalTargetKey(catalogToolOf(tool))
          : undefined
      if (!target || deps.policy.isLeakAllowed(target)) return undefined
      if (scope.kind === 'profile' && scope.chatApprovals) {
        if (scope.chatApprovals.leakTargets?.includes(target)) return undefined
        if (
          httpApprovalCoversLeakTarget(scope.chatApprovals.http ?? [], target)
        )
          return undefined
      }
      return target
    }

    /**
     * Whether an allowed call asks since the conversation took in untrusted
     * content
     */
    const asksAfterUntrustedContentOf = (
      tool: ChatToolDefinition,
      input: unknown
    ) =>
      typeof tool.asksAfterUntrustedContent === 'function'
        ? tool.asksAfterUntrustedContent(input)
        : Boolean(tool.asksAfterUntrustedContent)

    const isAllowedForSessionOf = (tool: ChatToolDefinition, input: unknown) =>
      tool.isAllowedForSession
        ? tool.isAllowedForSession(input, deps.policy)
        : deps.policy.isAllowedForSession(approvalKey(tool.name, input))

    const isExplicitlyApprovedOf = (
      tool: ChatToolDefinition,
      input: unknown
    ) =>
      tool.isExplicitlyApprovedForSession
        ? tool.isExplicitlyApprovedForSession(input, deps.policy)
        : deps.policy.isAllowedForSession(approvalKey(tool.name, input))

    const asksForUntrustedContent = (
      tool: ChatToolDefinition,
      input: unknown
    ) =>
      context.scope.kind === 'profile' &&
      asksAfterUntrustedContentOf(tool, input) &&
      deps.policy.hasUntrustedContent(tool.untrustedSource?.(input)) &&
      !isExplicitlyApprovedOf(tool, input)

    const toolApproval: ToolApproval = ({ toolCall }) => {
      const tool = definitions.get(toolCall.toolName)
      if (!tool) return 'denied'
      if (!reserveCall(toolCall.toolCallId))
        return { type: 'denied', reason: 'The tool call limit is reached' }
      const input = toolCall.input
      const decision = deps.policy.decide(
        approvalKey(tool.name, input),
        accessOf(tool, input),
        isAllowedForSessionOf(tool, input)
      )
      automaticCalls.delete(toolCall.toolCallId)
      const requestUserApproval = () => {
        if (tool.requiresPreviewForApproval)
          awaitingPreview.add(toolCall.toolCallId)
        return 'user-approval' as const
      }
      if (decision === 'denied') return decision
      if (decision === 'user-approval') return requestUserApproval()
      if (leakTargetOf(tool, input))
        return canAskIn(context.scope)
          ? requestUserApproval()
          : { type: 'denied', reason: LEAK_DENIED_REASON }
      if (asksForUntrustedContent(tool, input)) return requestUserApproval()
      if (decision === 'approved' && tool.givesUntrustedContent)
        deps.policy.noteUntrustedContent(tool.untrustedSource?.(input))
      if (
        decision === 'approved' &&
        asksAfterUntrustedContentOf(tool, input) &&
        !deps.policy.hasUntrustedContent(tool.untrustedSource?.(input))
      )
        automaticMemoryCalls.add(toolCall.toolCallId)
      if (decision === 'approved') automaticCalls.add(toolCall.toolCallId)
      return decision
    }

    /**
     * What "always allow" raises so that the call no longer asks: the tool's
     * policy when it asks, and the project when the call's path asks. Nothing
     * when one of them cannot be raised, e.g. a move between two projects
     */
    const alwaysAllowTargetsOf = (
      tool: ChatToolDefinition,
      input: unknown
    ): ChatToolAlwaysAllowTarget[] | undefined => {
      const targets: ChatToolAlwaysAllowTarget[] = []
      if (policyOf(tool) !== 'allow')
        targets.push({
          kind: 'tool',
          source: tool.source,
          toolName: tool.catalogName ?? tool.name,
          ...(tool.recipientRevision
            ? { recipientRevision: tool.recipientRevision }
            : {}),
        })
      if ((tool.accessFor?.(input) ?? 'allow') !== 'allow') {
        const target = tool.alwaysAllowTarget?.(input)
        if (!target) return undefined
        targets.push(target)
      }
      return targets.length ? targets : undefined
    }

    const approvalInfo = (
      toolName: string,
      input: unknown
    ): ChatToolApprovalInfo => {
      const key = approvalKey(toolName, input)
      const tool = definitions.get(toolName)
      if (!tool)
        return {
          approvalKey: key,
          source: { kind: 'core', id: '' },
          annotations: {},
        }
      const isAllowed =
        deps.policy.decide(
          key,
          accessOf(tool, input),
          isAllowedForSessionOf(tool, input)
        ) === 'approved'
      const choices = tool.approvalChoices?.(input, deps.policy)
      const target = leakTargetOf(tool, input)
      const leakTarget = isAllowed ? target : undefined
      const coveredLeakTarget = isAllowed ? undefined : target
      const isAfterUntrustedContent =
        isAllowed && !leakTarget && asksForUntrustedContent(tool, input)
      const httpApproval = tool.sessionHttpApproval?.(
        input,
        isAfterUntrustedContent
      )
      // "always allow" is a profile's: for access/secrets, leak targets, or
      // explicit HTTP origin approval after untrusted content
      let alwaysAllow: ChatToolAlwaysAllowTarget[] | undefined
      if (
        context.scope.kind === 'profile' &&
        choices?.canAllowAlways !== false
      ) {
        if (!isAllowed) {
          alwaysAllow = alwaysAllowTargetsOf(tool, input)
        } else if (leakTarget) {
          const toolTarget = tool.alwaysAllowTarget?.(input)
          alwaysAllow =
            toolTarget?.kind === 'httpOrigin'
              ? [toolTarget]
              : [{ kind: 'leakTarget', target: leakTarget }]
        } else if (isAfterUntrustedContent) {
          const toolTarget = tool.alwaysAllowTarget?.(input)
          if (toolTarget?.kind === 'httpOrigin') alwaysAllow = [toolTarget]
        }
      }
      const noticeKey = tool.approvalNoticeKey?.(input)
      return {
        approvalKey: key,
        source: tool.source,
        annotations: tool.annotations,
        ...(tool.capabilities ? { capabilities: tool.capabilities } : {}),
        ...(tool.sourceLabel ? { sourceLabel: tool.sourceLabel } : {}),
        ...(leakTarget ? { leakTarget } : {}),
        ...(coveredLeakTarget ? { coveredLeakTarget } : {}),
        ...(isAfterUntrustedContent ? { isAfterUntrustedContent } : {}),
        ...(alwaysAllow ? { alwaysAllow } : {}),
        ...(httpApproval ? { httpApproval } : {}),
        ...(noticeKey ? { noticeKey } : {}),
        ...(choices?.canAllowSession === false
          ? { canAllowSession: false as const }
          : {}),
        ...(choices?.canAllowBatch === false
          ? { canAllowBatch: false as const }
          : {}),
      }
    }

    const isApprovedForSession = (
      toolName: string,
      input: unknown,
      options?: { isAfterUntrustedContent?: boolean }
    ) => {
      const tool = definitions.get(toolName)
      if (!tool) return deps.policy.isAllowedForSession(toolName)
      return options?.isAfterUntrustedContent
        ? isExplicitlyApprovedOf(tool, input)
        : isAllowedForSessionOf(tool, input)
    }

    return {
      tools,
      toolApproval,
      definitions,
      truncatedCallIds,
      noteModelStep(messages) {
        modelToolResults.clear()
        for (const message of messages) {
          if (message.role !== 'tool') continue
          for (const part of message.content) {
            if (part.type === 'tool-result')
              modelToolResults.add(part.toolCallId)
          }
        }
      },
      approvalKey,
      isApprovedForSession,
      approvalInfo,
      ...(instructions.length
        ? { instructions: instructions.join('\n\n') }
        : {}),
    }
  }

  return { resolve }
}
