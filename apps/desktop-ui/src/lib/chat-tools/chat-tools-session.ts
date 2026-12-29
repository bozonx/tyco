import type { AiAttachedFile, ProfileMemoryMode } from '@tyco/shared'

import type { AiChatTools } from '../llm/llm-request'
import { TOOL_OUTPUT_CHARACTERS } from './chat-tool-output'
import { createChatToolApprovals } from './chat-tool-approvals'
import {
  createChatToolPolicy,
  type ChatToolDecision,
  type ChatToolPermissionsState,
} from './chat-tool-policy'
import {
  createChatToolRegistry,
  type ChatToolAlwaysAllowTarget,
  type ChatToolProvider,
} from './chat-tool-registry'
import { toolCallContextOf, type ToolScope } from './tool-catalog'

export interface ChatToolsSessionDependencies {
  providers: () => readonly ChatToolProvider[]
  /** Model steps one answer may take, see `llm.maxToolSteps` */
  getMaxStepCount: () => number
  /**
   * Writes "always allow" into the profile; the call runs once it is saved,
   * since Rust reads the profile for every call
   */
  alwaysAllow?: (targets: readonly ChatToolAlwaysAllowTarget[]) => Promise<void>
  /** Told when the permissions "in this chat" change, to keep them with it */
  onPermissionsChange?: (state: ChatToolPermissionsState) => void
  warn?: (message: string) => void
}

/** What a turn is asked for tools with */
export interface ChatToolsRequest {
  /** Null outside a profile chat */
  profileId: string | null
  modelId: string
  /** Whether the model can call tools at all */
  canUseTools: boolean
  /** Where the tools are offered, see `ToolScope` */
  scope: ToolScope
  getCurrentScope?: () => ToolScope
  /** The profile's long-term memory mode */
  memoryMode?: ProfileMemoryMode
  /** How much the outputs of the turn's tools may add to the request */
  outputBudgetCharacters?: number
  /** The originals attached to the conversation, for the file tools */
  attachedFiles?: readonly AiAttachedFile[]
  /** What the user wrote: the URLs it names may be read without asking */
  conversationText?: string
  hasPersonalData?: boolean
  /**
   * The tool results already in the conversation, e.g. of a chat reopened from
   * the history: what they brought in counts as in a call of this turn
   */
  previousToolResults?: readonly ChatToolResultRecord[]
}

/** A tool result the conversation holds */
export interface ChatToolResultRecord {
  toolName: string
  output: string
}

/**
 * The tools of one chat: which a turn may use, the permissions the user gave in
 * this conversation, and the calls waiting for the user
 */
export function createChatToolsSession(deps: ChatToolsSessionDependencies) {
  const policy = createChatToolPolicy({
    canAsk: true,
    onPermissionsChange: deps.onPermissionsChange,
  })
  const approvals = createChatToolApprovals()
  const registry = createChatToolRegistry({
    providers: deps.providers,
    policy,
    warn: deps.warn,
  })

  /** The tools for a turn; undefined for a turn without any */
  const toolsFor = async (
    request: ChatToolsRequest
  ): Promise<AiChatTools | undefined> => {
    if (!request.canUseTools) return undefined
    policy.noteKnownText(request.conversationText)
    // the memory is in the instructions of a profile chat, and attachments
    // are the user's own: from the start the chat holds personal data
    if (
      (request.scope.kind === 'profile' &&
        (request.memoryMode ?? 'auto') !== 'off') ||
      Boolean(request.attachedFiles?.length) ||
      request.hasPersonalData
    )
      policy.notePersonalData()
    const maxStepCount = deps.getMaxStepCount()
    const tools = await registry.resolve({
      maxToolCalls: maxStepCount,
      profileId: request.scope.kind === 'profile' ? request.profileId : null,
      modelId: request.modelId,
      scope: request.scope,
      getCurrentScope: request.getCurrentScope,
      callContext: toolCallContextOf(request.scope),
      memoryMode: request.memoryMode,
      outputBudgetCharacters:
        request.outputBudgetCharacters ?? maxStepCount * TOOL_OUTPUT_CHARACTERS,
      attachedFiles: request.attachedFiles,
    })
    if (!tools) return undefined
    for (const result of request.previousToolResults ?? []) {
      const tool = tools.definitions.get(result.toolName)
      const isPersonal = tool?.isPersonalResult
        ? tool.isPersonalResult(result.output)
        : (tool?.readsPersonalData ?? true)
      if (isPersonal) policy.notePersonalData()
      if (!tool || tool.givesUntrustedContent) policy.noteUntrustedContent()
    }
    return {
      tools,
      maxStepCount,
      policy,
      // the user decides on what the call would change, when the tool can tell
      requestApproval: async (approval, signal) => {
        const tool = tools.definitions.get(approval.toolName)
        let isPreviewRefused = false
        const preview = await tool
          ?.preview?.(approval.input, signal, approval.toolCallId)
          .catch(() => {
            isPreviewRefused = true
            return undefined
          })
        // the call cannot run: the user is not asked about it, and its
        // execution tells the model why without doing anything
        if (tool?.requiresPreviewForApproval && !preview) return 'deny'
        if (isPreviewRefused && tool?.skipsApprovalOnPreviewError)
          return 'allow-once'
        // "always allow" only where it can be saved; for HTTP, require a
        // successful Rust `prepare` preview and use its resolved origin/class.
        const { alwaysAllow, ...rest } = approval
        let resolvedAlwaysAllow:
          readonly ChatToolAlwaysAllowTarget[] | undefined =
          alwaysAllow && deps.alwaysAllow ? alwaysAllow : undefined
        if (
          resolvedAlwaysAllow?.some((target) => target.kind === 'httpOrigin')
        ) {
          if (preview?.kind === 'http-request') {
            resolvedAlwaysAllow = resolvedAlwaysAllow.map((target) =>
              target.kind === 'httpOrigin'
                ? {
                    kind: 'httpOrigin',
                    approval: {
                      ...target.approval,
                      origin: preview.request.origin,
                      addressClass: preview.request.addressClass,
                    },
                  }
                : target
            )
          } else {
            resolvedAlwaysAllow = undefined
          }
        }
        const resolvedHttpApproval =
          preview?.kind === 'http-request' && rest.httpApproval
            ? {
                ...rest.httpApproval,
                origin: preview.request.origin,
                addressClass: preview.request.addressClass,
              }
            : rest.httpApproval
        const shown = {
          ...rest,
          ...(resolvedHttpApproval
            ? { httpApproval: resolvedHttpApproval }
            : {}),
          ...(resolvedAlwaysAllow ? { alwaysAllow: resolvedAlwaysAllow } : {}),
          ...(preview ? { preview } : {}),
        }
        const decision = await approvals.request(shown, signal)
        return decision === 'allow-always'
          ? persistAlwaysAllow(resolvedAlwaysAllow)
          : decision
      },
    }
  }

  /**
   * Saves "always allow" in the profile. A failure still lets the call run
   * once.
   */
  const persistAlwaysAllow = async (
    targets: readonly ChatToolAlwaysAllowTarget[] | undefined
  ): Promise<ChatToolDecision> => {
    if (!targets?.length || !deps.alwaysAllow) return 'allow-once'
    try {
      await deps.alwaysAllow(targets)
    } catch (error) {
      deps.warn?.(`Could not save the permission: ${String(error)}`)
      return 'allow-once'
    }
    return 'allow-always'
  }

  /**
   * Whether a turn may get any tools, decided without asking the providers:
   * enough to keep part of the context for the steps. Reply blocks are always
   * offered, so any model that calls tools gets some
   */
  const mayOfferTools = (request: Pick<ChatToolsRequest, 'canUseTools'>) =>
    request.canUseTools

  return {
    toolsFor,
    mayOfferTools,
    /** The calls waiting for the user, oldest first */
    pendingApprovals: approvals.pending,
    answerApproval: approvals.answer,
    /** Answers every call of a batch that still waits */
    answerApprovalBatch: approvals.answerBatch,
    /** A new conversation starts without the permissions of the last one */
    resetPermissions: policy.reset,
    /** What the chat keeps of its permissions, saved with it */
    exportPermissions: policy.exportPermissions,
    /** Gives a reopened chat its permissions back */
    restorePermissions: policy.restorePermissions,
    dispose: approvals.cancelAll,
  }
}
