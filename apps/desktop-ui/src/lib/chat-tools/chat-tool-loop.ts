import {
  toolApprovalResponse,
  type ModelMessage,
  type PrepareStep,
} from '@bozonx/ai-kit'
import type { ChatMessagePart, ChatToolCallState } from '@tyco/shared'

import {
  LlmError,
  type LlmStreamEvent,
  type LlmStreamOptions,
} from '../llm/llm-client'
import type { LlmPrompt } from '../llm/llm-prompt'
import { toolOutputText } from './chat-tool-output'
import type { ChatToolDecision, ChatToolPolicy } from './chat-tool-policy'
import type {
  ChatToolApprovalInfo,
  ChatToolPreview,
  ChatToolSet,
} from './chat-tool-registry'

/** A call the model made that waits for the user */
export interface ChatToolApprovalRequest extends Partial<
  Omit<ChatToolApprovalInfo, 'approvalKey'>
> {
  approvalId: string
  toolCallId: string
  toolName: string
  input: unknown
  /** What "allow in this chat" of the call is remembered by */
  approvalKey: string
  /** The calls of the same model step that ask too, this one among them */
  batchId?: string
  /** What the call would change, when the tool can tell */
  preview?: ChatToolPreview
}

/** Told to the model about a call the user refused */
const DENIED_REASON = 'This tool call was not approved.'

export interface ChatToolLoopDependencies {
  /** One streamed call on the chat's model */
  stream: (
    prompt: LlmPrompt,
    options: LlmStreamOptions
  ) => AsyncIterable<LlmStreamEvent>
  /**
   * Asks the user about a call. Without anybody to ask — a chat run through the
   * external API — it answers `deny` at once
   */
  requestApproval: (
    request: ChatToolApprovalRequest,
    signal: AbortSignal
  ) => Promise<ChatToolDecision>
  policy: ChatToolPolicy
}

export interface ChatToolLoopInput {
  prompt: LlmPrompt
  /** Null for a turn without tools: the loop is then one plain call */
  tools: ChatToolSet | null
  /** Model steps the whole turn may take, approvals included */
  maxStepCount: number
  signal: AbortSignal
  /** The call settings besides the tools: models, temperature, output cap */
  options?: Omit<LlmStreamOptions, 'signal' | 'tools' | 'maxSteps'>
  /** The parts and the text so far, after every change */
  onUpdate: (state: ChatToolLoopState) => void
  onModel?: (model: { provider: string; model: string }) => void
}

export interface ChatToolLoopState {
  /** The answer's text: every text part, in order */
  content: string
  parts: ChatMessagePart[]
}

type ToolCallPart = Extract<ChatMessagePart, { type: 'tool-call' }>

/**
 * The last step of a call answers in words: no tools are offered to it, so a
 * turn ends with an answer rather than with a call nobody will run
 */
function prepareToolStep(stepCount: number, tools: ChatToolSet): PrepareStep {
  return ({ stepNumber, messages }) => {
    // Approved calls can resume before the model gets the other results of
    // their step. Only messages about to be sent to the model count as seen.
    tools.noteModelStep?.(messages ?? [])
    return stepNumber >= stepCount - 1
      ? { activeTools: [], toolChoice: 'none' }
      : undefined
  }
}

/**
 * One chat turn with tools: streams the answer, records each step as a part of
 * the message, stops for the user's approval and continues, and keeps the turn
 * within its steps. Plain code, so that the same loop serves the chat window, a
 * chat run through the external API, the quick AI request and the agent of AI
 * commands
 *
 * Resolves with the final state; aborted, it resolves with what came so far.
 *
 * @throws LlmError
 */
export async function runChatToolLoop(
  deps: ChatToolLoopDependencies,
  input: ChatToolLoopInput
): Promise<ChatToolLoopState> {
  const state: ChatToolLoopState = { content: '', parts: [] }
  const calls = new Map<string, ToolCallPart>()
  let messages: ModelMessage[] = input.prompt.messages
  let stepsUsed = 0
  // a new text part begins after anything that is not text
  const open: { text: Extract<ChatMessagePart, { type: 'text' }> | null } = {
    text: null,
  }

  const publish = () => {
    state.content = state.parts
      .filter((part) => part.type === 'text')
      .map((part) => part.text)
      .join('\n\n')
    input.onUpdate({ content: state.content, parts: [...state.parts] })
  }

  const push = (part: ChatMessagePart) => {
    state.parts.push(part)
    open.text = part.type === 'text' ? part : null
  }

  // Replace parts instead of mutating published objects in place so reactive
  // UI proxies see a new reference and update tool call state immediately.
  const replacePart = <T extends ChatMessagePart>(current: T, next: T) => {
    const index = state.parts.indexOf(current)
    if (index !== -1) state.parts[index] = next
  }

  const updateCall = (
    toolCallId: string,
    patch: (call: ToolCallPart) => ToolCallPart
  ) => {
    const call = calls.get(toolCallId)
    if (!call) return
    const next = patch(call)
    calls.set(toolCallId, next)
    replacePart(call, next)
  }

  const setCallState = (toolCallId: string, callState: ChatToolCallState) => {
    updateCall(toolCallId, (call) => {
      const next: ToolCallPart = { ...call, state: callState }
      if (callState !== 'awaiting-approval') delete next.approvalId
      return next
    })
  }

  for (;;) {
    const stepCount = input.maxStepCount - stepsUsed
    if (stepCount < 1) {
      const error = new LlmError(
        'step_limit',
        'The model used up its tool steps without answering'
      )
      error.partialText = state.content
      throw error
    }
    const requests: ChatToolApprovalRequest[] = []
    let finish: Extract<LlmStreamEvent, { type: 'finish' }> | undefined
    // ends the call early once a tool that ends the turn has run
    const callAbort = new AbortController()
    const abortCall = () => callAbort.abort()
    input.signal.addEventListener('abort', abortCall, { once: true })
    let hasEndingResult = false
    let isEndedByTool = false

    const options: LlmStreamOptions = {
      ...input.options,
      signal: callAbort.signal,
      ...(input.tools
        ? {
            tools: input.tools.tools,
            toolApproval: input.tools.toolApproval,
            maxSteps: stepCount,
            prepareStep: prepareToolStep(stepCount, input.tools),
          }
        : {}),
    }

    try {
      for await (const event of deps.stream(
        { ...input.prompt, messages },
        options
      )) {
        switch (event.type) {
          case 'model':
            input.onModel?.({ provider: event.provider, model: event.model })
            continue
          case 'text':
            if (open.text) {
              const next = { ...open.text, text: open.text.text + event.text }
              replacePart(open.text, next)
              open.text = next
            } else {
              push({ type: 'text', text: event.text })
            }
            break
          case 'reasoning':
            // Not kept until the chat can show it: stored unseen, it only grows
            // the history, and the model is not sent it back
            continue
          case 'tool-call': {
            const tool = input.tools?.definitions.get(event.toolName)
            const call: ToolCallPart = {
              type: 'tool-call',
              toolCallId: event.toolCallId,
              toolName: event.toolName,
              ...(tool?.labelKey ? { labelKey: tool.labelKey } : {}),
              ...(tool?.label ? { label: tool.label } : {}),
              ...(tool?.icon ? { icon: tool.icon } : {}),
              input: event.input,
              state: 'pending',
            }
            calls.set(event.toolCallId, call)
            push(call)
            break
          }
          case 'tool-result': {
            setCallState(event.toolCallId, event.isError ? 'error' : 'done')
            const storedInput = input.tools?.definitions.get(
              event.toolName
            )?.storedInput
            if (storedInput && !event.isError)
              updateCall(event.toolCallId, (call) => ({
                ...call,
                input: storedInput(call.input),
              }))
            if (
              !event.isError &&
              input.tools?.definitions.get(event.toolName)?.endsTurn
            ) {
              hasEndingResult = true
            }
            push({
              type: 'tool-result',
              toolCallId: event.toolCallId,
              toolName: event.toolName,
              // already cut to the tool's limit when it ran: kept as the model saw it
              output: toolOutputText(event.output),
              ...(event.isError ? { isError: true } : {}),
              ...(input.tools?.truncatedCallIds.has(event.toolCallId)
                ? { isTruncated: true }
                : {}),
            })
            break
          }
          case 'tool-denied':
            setCallState(event.toolCallId, 'denied')
            break
          case 'approval-request': {
            updateCall(event.toolCallId, (call) => ({
              ...call,
              state: 'awaiting-approval',
              approvalId: event.approvalId,
            }))
            requests.push({
              ...input.tools?.approvalInfo(event.toolName, event.input),
              approvalId: event.approvalId,
              toolCallId: event.toolCallId,
              toolName: event.toolName,
              input: event.input,
              approvalKey:
                input.tools?.approvalKey(event.toolName, event.input) ??
                event.toolName,
              batchId: `step-${stepsUsed}`,
            })
            break
          }
          case 'step-finish':
            stepsUsed += 1
            if (hasEndingResult && requests.length === 0) {
              isEndedByTool = true
              break
            }
            continue
          case 'sources':
            push({ type: 'sources', sources: event.sources })
            break
          case 'file':
            // Files are kept from phase 6 on, once there is storage for them
            continue
          case 'finish':
            finish = event
            continue
        }
        publish()
        if (isEndedByTool) break
      }
    } catch (error) {
      // the early end aborts the call; anything else is a real failure
      if (!isEndedByTool || input.signal.aborted) throw error
    } finally {
      input.signal.removeEventListener('abort', abortCall)
    }

    if (isEndedByTool) {
      callAbort.abort()
      return state
    }
    if (!finish || input.signal.aborted) return state
    if (finish.finishReason === 'stop' || requests.length === 0) return state

    // every call of the step that asks waits at once: the user answers them
    // together, one by one or all at the same time
    const decisions = await Promise.all(
      requests.map((request) => {
        const tool = input.tools?.definitions.get(request.toolName)
        if (tool?.requiresPreviewForApproval)
          return deps.requestApproval(request, input.signal)
        return (!request.leakTarget &&
          (input.tools?.isApprovedForSession?.(
            request.toolName,
            request.input,
            { isAfterUntrustedContent: request.isAfterUntrustedContent }
          ) ??
            deps.policy.isAllowedForSession(request.approvalKey))) ||
          (request.leakTarget !== undefined &&
            deps.policy.isLeakAllowed(request.leakTarget))
          ? Promise.resolve<ChatToolDecision>('allow-once')
          : deps.requestApproval(request, input.signal)
      })
    )
    if (input.signal.aborted) return state
    const responses: ModelMessage[] = requests.map((request, index) => {
      const isApproved = deps.policy.answer(
        request.approvalKey,
        decisions[index]!,
        {
          leakTarget: request.leakTarget,
          coveredLeakTarget: request.coveredLeakTarget,
          httpApproval: request.httpApproval,
        }
      )
      setCallState(request.toolCallId, isApproved ? 'pending' : 'denied')
      return toolApprovalResponse({
        approvalId: request.approvalId,
        approved: isApproved,
        ...(isApproved ? {} : { reason: DENIED_REASON }),
      })
    })
    publish()
    messages = [...messages, ...finish.responseMessages, ...responses]
  }
}
