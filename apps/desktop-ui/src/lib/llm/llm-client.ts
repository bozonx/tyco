import type { z } from 'zod'
import { errorMessage } from '@tyco/shared/value-guards'
import {
  AiError,
  AllCandidatesFailedError,
  CatalogError,
  NoSuitableModelError,
  createAiKit,
  type AiErrorKind,
  type AiKit,
  type KeyProvider,
  type ModelMessage,
  type PrepareStep,
  type StreamRequest,
  type ToolApproval,
  type ToolSet,
  type Transport,
} from '@bozonx/ai-kit'
import type { LlmConfig, LlmModel, LlmTask } from '@tyco/shared'

import { buildLlmCatalog, buildProviderFactories } from './llm-catalog'
import { bindTaskModel, modelRequestOptions } from './llm-model-request'
import type { LlmPrompt } from './llm-prompt'
import { isModelOutput, toStreamEvent } from './llm-stream-events'

/**
 * A whole answer may take a while on a slow local model; ai-kit's own default
 * budget is meant for a server
 */
const CALL_TIMEOUT_MS = 300_000

export type LlmErrorKind =
  | Exclude<AiErrorKind, 'no_candidates'>
  | 'no_model'
  | 'config'
  | 'unknown'
  | 'image_unsupported'
  | 'output_truncated'
  | 'unsafe_correction'
  | 'insufficient_credits'
  | 'entitlement_denied'
  | 'email_not_verified'
  | 'account_suspended'
  /** The tool loop used up its steps while the model still called tools */
  | 'step_limit'

export class LlmError extends Error {
  readonly kind: LlmErrorKind
  partialText?: string

  constructor(kind: LlmErrorKind, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'LlmError'
    this.kind = kind
  }
}

export interface LlmClientDependencies {
  getConfig: () => LlmConfig
  transport: Transport
  keys: KeyProvider
  timeoutMs?: number
  onBillingRequestSettled?: () => void
}

/** Local Ollama runs without an API key; Billing always requires one */
export function isKeylessProvider(config: LlmConfig, providerId: string) {
  return config.providers.some(
    (provider) => provider.id === providerId && provider.type === 'ollama'
  )
}

/** A configured task, or the chat, which runs on the model picked in it */
export type LlmRunName = LlmTask | 'chat'

interface LlmCallOptions {
  schema?: z.ZodType<unknown>
  /** The model id to use instead of the task's model; the chat passes its pick */
  modelId?: string
  signal?: AbortSignal
  billingCancelSignal?: AbortSignal
  onBillingRequest?: (id: string) => void
  /** Replaces the temperature of the model */
  temperature?: number
  /** Caps the answer below the model's own output limit */
  maxOutputTokens?: number
}

interface LlmRunOptions extends LlmCallOptions {
  /** Streams the answer; each piece of text as it arrives */
  onChunk?: (text: string) => void
  onModel?: (model: { provider: string; model: string }) => void
}

/** Tools for one call. Without them `stream` is a plain streamed answer */
export interface LlmStreamOptions extends LlmCallOptions {
  tools?: ToolSet
  /** Which calls wait for a decision; `user-approval` ends the call there */
  toolApproval?: ToolApproval
  /** Model steps the call may take; each tool round trip is one */
  maxSteps?: number
  activeTools?: string[]
  prepareStep?: PrepareStep
}

/** What a streamed call produces, in the app's own terms */
export type LlmStreamEvent =
  | { type: 'model'; provider: string; model: string }
  | { type: 'text'; text: string }
  | { type: 'reasoning'; text: string }
  | { type: 'tool-call'; toolCallId: string; toolName: string; input: unknown }
  | {
      type: 'tool-result'
      toolCallId: string
      toolName: string
      output: unknown
      isError: boolean
    }
  | { type: 'tool-denied'; toolCallId: string; toolName: string }
  /** A call waits for the user; the stream finishes right after */
  | {
      type: 'approval-request'
      approvalId: string
      toolCallId: string
      toolName: string
      input: unknown
    }
  | { type: 'step-finish'; step: number; finishReason: string }
  | { type: 'file'; mediaType: string; data: string }
  | {
      type: 'sources'
      sources: Array<{ url: string; title?: string; snippet?: string }>
    }
  /**
   * The call is over. `tool-calls` means it stopped at approval requests and
   * continues with `responseMessages` once they are answered
   */
  | {
      type: 'finish'
      finishReason: 'stop' | 'tool-calls'
      text: string
      responseMessages: ModelMessage[]
    }

export interface LlmClient {
  /**
   * Runs a task on its model, or on `options.modelId`. Resolves with the text
   * produced so far when aborted
   *
   * @throws LlmError
   */
  run: (
    task: LlmRunName,
    prompt: LlmPrompt,
    options?: LlmRunOptions
  ) => Promise<string>
  /**
   * The same call as events, with tools. Ends without `finish` when aborted
   *
   * @throws LlmError
   */
  stream: (
    task: LlmRunName,
    prompt: LlmPrompt,
    options?: LlmStreamOptions
  ) => AsyncGenerator<LlmStreamEvent, void, undefined>
}

const hasImages = (prompt: LlmPrompt) =>
  prompt.messages.some(
    (message) =>
      Array.isArray(message.content) &&
      message.content.some(
        (part) => part.type === 'file' && part.mediaType.startsWith('image/')
      )
  )

/** Words a provider uses when it refuses images */
const IMAGE_REFUSAL_PATTERN =
  /\b(?:image|images|vision|multimodal|image_url)\b/i

/** The failure of a model, named as an image refusal when that is what it was */
function modelFailure(error: LlmError, prompt: LlmPrompt): LlmError {
  if (
    hasImages(prompt) &&
    (error.kind === 'invalid_request' || error.kind === 'unknown') &&
    IMAGE_REFUSAL_PATTERN.test(error.message)
  ) {
    return new LlmError('image_unsupported', error.message, { cause: error })
  }
  return error
}

export function createLlmClient(deps: LlmClientDependencies): LlmClient {
  const kits = new Map<string, AiKit>()

  /** Rebuilt when the config changes, reused otherwise */
  const kitFor = (
    config: LlmConfig,
    timeoutMs = CALL_TIMEOUT_MS,
    trackingTransport?: Transport
  ): AiKit => {
    const key = `${timeoutMs}:${JSON.stringify(config)}`

    const cached = kits.get(key)
    if (cached && !trackingTransport) return cached
    const catalog = buildLlmCatalog(config)
    if (!catalog) {
      throw new LlmError('no_model', 'No language model is configured')
    }
    const kit = createAiKit({
      catalog,
      keys: deps.keys,
      transport: trackingTransport ?? deps.transport,
      providers: buildProviderFactories(config),
      retry: { totalTimeoutMs: timeoutMs },
    })
    if (!trackingTransport) {
      if (kits.size >= 20) kits.clear()
      kits.set(key, kit)
    }
    return kit
  }

  /** The model a call uses and the time it has */
  const startCall = (task: LlmRunName, options: LlmCallOptions) => {
    const config = deps.getConfig()
    const modelId =
      options.modelId ?? (task === 'chat' ? '' : config.tasks[task].modelId)
    const model = modelId
      ? config.models.find((item) => item.id === modelId)
      : undefined
    if (!model) {
      throw new LlmError(
        'no_model',
        `No language model is configured for ${task}`
      )
    }
    const timeoutMs = deps.timeoutMs ?? CALL_TIMEOUT_MS
    const deadline = Date.now() + timeoutMs
    const timeoutSignal = AbortSignal.timeout(timeoutMs)
    const signal = options.signal
      ? AbortSignal.any([options.signal, timeoutSignal])
      : timeoutSignal
    return { config, model, deadline, signal }
  }

  /** The request for one model, with the kit that sends it */
  const requestFor = (
    config: LlmConfig,
    task: LlmRunName,
    model: LlmModel,
    prompt: LlmPrompt,
    options: LlmCallOptions,
    signal: AbortSignal,
    deadline: number
  ) => {
    // the catalog's task classes come from the task models; the chat is one too
    const cancelSignal = options.billingCancelSignal ?? options.signal
    const abortListeners: Array<() => void> = []
    const trackingTransport: Transport | undefined =
      model.providerId === 'billing' &&
      (cancelSignal || options.onBillingRequest)
        ? {
            ...deps.transport,
            async fetch(input, init) {
              const request = new Request(input, init)
              if (
                !new URL(request.url).pathname.endsWith('/chat/completions')
              ) {
                return deps.transport.fetch(input, init)
              }
              request.signal.throwIfAborted()
              const id = crypto.randomUUID()
              request.headers.set('x-billing-request-id', id)
              const cancel = () => {
                const url = new URL(request.url)
                url.pathname = url.pathname.replace(
                  /chat\/completions$/,
                  `requests/${id}/cancel`
                )
                url.search = ''
                const authorization = request.headers.get('authorization')
                void deps.transport
                  .fetch(url, {
                    method: 'POST',
                    headers: authorization ? { authorization } : {},
                    signal: AbortSignal.timeout(5000),
                  })
                  .then((response) => response.body?.cancel())
                  .catch(() => undefined)
              }
              cancelSignal?.addEventListener('abort', cancel, { once: true })
              abortListeners.push(() =>
                cancelSignal?.removeEventListener('abort', cancel)
              )
              options.onBillingRequest?.(id)
              return deps.transport.fetch(request)
            },
          }
        : undefined
    const kit = kitFor(
      bindTaskModel(config, task, model),
      deps.timeoutMs,
      trackingTransport
    )
    const request: StreamRequest = {
      name: task,
      policy: { taskClass: task },
      ...prompt,
      ...modelRequestOptions(config, model, options),
      abortSignal: signal,
      totalTimeoutMs: Math.max(1, deadline - Date.now()),
    }
    return {
      kit,
      request,
      dispose: () => abortListeners.forEach((remove) => remove()),
    }
  }

  async function* stream(
    task: LlmRunName,
    prompt: LlmPrompt,
    options: LlmStreamOptions = {}
  ): AsyncGenerator<LlmStreamEvent, void, undefined> {
    if (options.signal?.aborted) return
    const { config, model, deadline, signal } = startCall(task, options)
    const hasTools = Boolean(options.tools && Object.keys(options.tools).length)
    if (task === 'aiTask' && hasTools && !model.canUseTools) {
      throw new LlmError(
        'tools_unsupported',
        'The selected model does not support tool calling'
      )
    }
    let hasEmitted = false
    let text = ''
    let pendingApprovalCount = 0
    let dispose: (() => void) | undefined
    try {
      const prepared = requestFor(
        config,
        task,
        model,
        prompt,
        options,
        signal,
        deadline
      )
      dispose = prepared.dispose
      const { kit, request } = prepared
      if (hasTools) {
        request.tools = options.tools
        if (options.toolApproval) request.toolApproval = options.toolApproval
        if (options.maxSteps !== undefined) request.maxSteps = options.maxSteps
        if (options.activeTools) request.activeTools = options.activeTools
        if (options.prepareStep) request.prepareStep = options.prepareStep
      }

      let isCompleted = false
      for await (const part of kit.stream(request)) {
        if (isModelOutput(part)) hasEmitted = true
        const event = toStreamEvent(part)
        if (event) {
          if (event.type === 'text') text += event.text
          if (event.type === 'approval-request') pendingApprovalCount += 1
          yield event
          continue
        }
        switch (part.type) {
          case 'error': {
            if (options.signal?.aborted) return
            const error = new LlmError(errorKind(part.kind), part.message)
            error.partialText = text
            throw error
          }
          case 'finish':
            if (part.finishReason === 'tool-calls') {
              // without a request to answer, the steps simply ran out
              if (pendingApprovalCount === 0) {
                const error = new LlmError(
                  'step_limit',
                  'The model used up its tool steps without answering'
                )
                error.partialText = text
                throw error
              }
            } else {
              ensureCompleteAnswer(part.finishReason, text)
            }
            isCompleted = true
            yield {
              type: 'finish',
              finishReason:
                part.finishReason === 'tool-calls' ? 'tool-calls' : 'stop',
              text,
              responseMessages: part.responseMessages,
            }
            break
          default:
            break
        }
      }
      if (!isCompleted) {
        if (options.signal?.aborted) return
        ensureCompleteAnswer('unknown', text)
      }
      return
    } catch (error) {
      if (options.signal?.aborted) return
      if (signal.aborted) {
        const timeout = new LlmError(
          'timeout',
          'The language model request timed out'
        )
        timeout.partialText = text
        throw timeout
      }
      const llmError = toLlmError(error)
      if (hasEmitted || llmError.partialText) throw llmError
      throw modelFailure(llmError, prompt)
    } finally {
      dispose?.()
      if (model.providerId === 'billing') deps.onBillingRequestSettled?.()
    }
  }

  /** A whole answer without streaming: nothing reaches anybody until it is over */
  async function generate(
    task: LlmRunName,
    prompt: LlmPrompt,
    options: LlmRunOptions
  ) {
    const { config, model, deadline, signal } = startCall(task, options)
    let dispose: (() => void) | undefined
    try {
      const prepared = requestFor(
        config,
        task,
        model,
        prompt,
        options,
        signal,
        deadline
      )
      dispose = prepared.dispose
      const { kit, request } = prepared
      const result = await kit.generate({ ...request, schema: options.schema })
      options.onModel?.({ provider: result.provider, model: result.model })
      ensureCompleteAnswer(result.finishReason, result.text)
      return options.schema ? JSON.stringify(result.object) : result.text
    } catch (error) {
      if (options.signal?.aborted) return ''
      if (signal.aborted) {
        throw new LlmError('timeout', 'The language model request timed out')
      }
      const llmError = toLlmError(error)
      if (llmError.partialText) throw llmError
      throw modelFailure(llmError, prompt)
    } finally {
      dispose?.()
      if (model.providerId === 'billing') deps.onBillingRequestSettled?.()
    }
  }

  return {
    stream,
    async run(task, prompt, options = {}) {
      if (options.signal?.aborted) return ''
      if (!options.onChunk) return generate(task, prompt, options)
      let text = ''
      for await (const event of stream(task, prompt, options)) {
        if (event.type === 'model') {
          options.onModel?.({ provider: event.provider, model: event.model })
        } else if (event.type === 'text') {
          text += event.text
          options.onChunk(event.text)
        }
      }
      return text
    },
  }
}

function ensureCompleteAnswer(finishReason: string, text: string) {
  if (finishReason === 'stop' && text.trim()) return
  const kind =
    finishReason === 'length'
      ? 'output_truncated'
      : finishReason === 'content-filter'
        ? 'content_filter'
        : 'invalid_output'
  const error = new LlmError(
    kind,
    finishReason === 'length'
      ? 'The answer reached its output token limit'
      : `The model returned an incomplete answer (${finishReason})`
  )
  error.partialText = text
  throw error
}

function errorStatusCode(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined
  const candidate = error as { status?: unknown; statusCode?: unknown }
  if (typeof candidate.status === 'number') return candidate.status
  if (typeof candidate.statusCode === 'number') return candidate.statusCode
  return undefined
}

function billingErrorKind(
  message: string,
  statusCode?: number
): LlmErrorKind | undefined {
  if (statusCode === 402 || /INSUFFICIENT_CREDITS/i.test(message)) {
    return 'insufficient_credits'
  }
  if (/EMAIL_NOT_VERIFIED/i.test(message)) {
    return 'email_not_verified'
  }
  if (/ACCOUNT_SUSPENDED|ACCOUNT_DELETED/i.test(message)) {
    return 'account_suspended'
  }
  if (statusCode === 403 || /ENTITLEMENT_DENIED/i.test(message)) {
    return 'entitlement_denied'
  }
  if (/LIMIT_EXCEEDED/i.test(message)) {
    return 'rate_limit'
  }
  return undefined
}

export function toLlmError(error: unknown): LlmError {
  if (error instanceof LlmError) return error
  if (error instanceof NoSuitableModelError) {
    return new LlmError('no_model', error.message, { cause: error })
  }
  if (error instanceof CatalogError) {
    return new LlmError('config', error.message, { cause: error })
  }
  if (error instanceof AllCandidatesFailedError) {
    // The primary's failure is the one the user can act on
    const first = error.failures[0]?.error
    const msg = first?.message ?? error.message
    const billingKind = billingErrorKind(msg, errorStatusCode(first))
    return new LlmError(
      billingKind ?? (first ? errorKind(first.kind) : 'unknown'),
      msg,
      { cause: error }
    )
  }
  if (error instanceof AiError) {
    const billingKind = billingErrorKind(error.message, errorStatusCode(error))
    return new LlmError(billingKind ?? errorKind(error.kind), error.message, {
      cause: error,
    })
  }
  const message = errorMessage(error)
  return new LlmError(
    billingErrorKind(message, errorStatusCode(error)) ?? 'unknown',
    message,
    { cause: error }
  )
}

function errorKind(kind: AiErrorKind): LlmErrorKind {
  return kind === 'no_candidates' ? 'no_model' : kind
}
