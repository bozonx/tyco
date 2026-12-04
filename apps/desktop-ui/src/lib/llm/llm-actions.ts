import {
  keepSurroundingWhitespace,
  type AppConfig,
  type UserConfig,
  type ChatMessage,
} from '@tyco/shared'
import { ZodError } from 'zod'
import { LlmInstructionKind } from '../../types'
import {
  CHAT_TITLE_INSTRUCTIONS,
  chatTitleSource,
  cleanGeneratedTitle,
} from '../chat/chat-title'
import type {
  createLlmRequest,
  AiChatTurnOptions,
  AiRequestOptions,
} from './llm-request'
import {
  CONTEXTUAL_CORRECTION_SCHEMA,
  CONTEXTUAL_CORRECTION_INSTRUCTION,
} from '../stt/contextual-correction'
import { LlmError } from './llm-client'
import { cleanLlmOutput } from './llm-output'

type TextTaskKind =
  | LlmInstructionKind.CORRECTION
  | LlmInstructionKind.TRANSFORMATION
  | LlmInstructionKind.STYLING

export interface LlmActionsDependencies {
  aiRequest: ReturnType<typeof createLlmRequest>
  getUserConfig: () => UserConfig
  getAppConfig: () => AppConfig
  notifyEmptyText: () => void
}

export function extractJsonFromResponse(raw: string): unknown {
  const trimmed = raw.trim()
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/)
  const candidate = fenceMatch ? fenceMatch[1].trim() : trimmed
  return JSON.parse(candidate)
}

function canRetryWithoutCorrectionSchema(error: unknown): boolean {
  if (error instanceof SyntaxError || error instanceof ZodError) return true
  return (
    error instanceof LlmError &&
    (error.kind === 'invalid_output' ||
      (error.kind === 'invalid_request' &&
        /\b(?:response_format|json[_ -]schema|structured output)\b/i.test(
          error.message
        )))
  )
}

/**
 * The rules of a voice correction, with the message a voice reply answers: its
 * names and terms are the ones the speaker most likely used
 */
export function voiceCorrectionRules(
  rules: string | undefined,
  replyTo: string | undefined
): string | undefined {
  const message = replyTo?.trim()
  if (!message) return rules
  const context = `The dictated text replies to this message; spell its names and terms the same way:\n<message>\n${message}\n</message>`
  return rules?.trim() ? `${rules}\n\n${context}` : context
}

export function createLlmActions(deps: LlmActionsDependencies) {
  const { aiRequest } = deps
  const voiceCorrection = async (
    text: string,
    signal?: AbortSignal,
    replyTo?: string
  ) => {
    const userConfig = deps.getUserConfig()

    return await aiRequest('correction', text, {
      instructions:
        deps.getAppConfig().aiInstructions[LlmInstructionKind.VOICE_CORRECTION],
      rules: voiceCorrectionRules(
        userConfig.llm?.tasks.voiceCorrection.rule,
        replyTo
      ),
      signal,
    })
  }

  /**
   * A chat turn. The chat decides its instructions and rules: "Ask AI" and a
   * profile follow different ones
   */
  const sendChatMessage = async (
    message: string | ChatMessage,
    prevMessages: ChatMessage[],
    devInstructions: string | undefined,
    options: Omit<AiChatTurnOptions, 'models' | 'instructions' | 'rules'> & {
      modelId: string
      rules?: string
    }
  ) => {
    const { modelId, rules, ...rest } = options
    return await aiRequest.chatTurn(
      [
        ...prevMessages,
        typeof message === 'string'
          ? { role: 'user', content: message }
          : message,
      ],
      {
        ...rest,
        modelId,
        notifyError: false,
        instructions:
          devInstructions ??
          deps.getAppConfig().aiInstructions[LlmInstructionKind.CHAT],
        rules,
      }
    )
  }

  /** A short title for a conversation; empty when none came out */
  const generateChatTitle = async (
    question: string,
    answer: string,
    modelId: string,
    signal?: AbortSignal
  ) => {
    const raw = await aiRequest(
      LlmInstructionKind.CHAT,
      chatTitleSource(question, answer),
      {
        modelId,
        notifyError: false,
        instructions: CHAT_TITLE_INSTRUCTIONS,
        signal,
      }
    )
    return cleanGeneratedTitle(raw)
  }

  type TextTaskOptions = Pick<AiRequestOptions, 'signal' | 'notifyError'>

  /**
   * Runs a task over `text` under `rules`; the result comes without the
   * wrapping a model may add for correction. Custom rules can request their own
   * output format. An empty input is reported unless errors are not
   */
  const runTextTask = async (
    kind: TextTaskKind,
    text: string | undefined,
    rules: string | undefined,
    options: TextTaskOptions
  ): Promise<string> => {
    if (!text?.trim()) {
      if (options.notifyError !== false) deps.notifyEmptyText()
      return ''
    }
    const task = kind === LlmInstructionKind.CORRECTION ? kind : 'rewrite'
    const result = await aiRequest(task, text, {
      ...options,
      instructions: deps.getAppConfig().aiInstructions[kind],
      rules,
    })
    // a correction keeps the whitespace around the text: models drop a
    // leading indent or a trailing line break, which would read as an edit
    const cleaned =
      kind === LlmInstructionKind.CORRECTION && result.trim()
        ? keepSurroundingWhitespace(text, cleanLlmOutput(result, text))
        : result
    if (
      kind === LlmInstructionKind.CORRECTION &&
      !cleaned.trim() &&
      !options.signal?.aborted
    )
      throw new LlmError(
        'invalid_output',
        'The model returned an empty correction'
      )
    return cleaned
  }

  /** Runs a task under an own instruction, which must not be empty */
  const promptTask =
    (kind: TextTaskKind) =>
    (prompt: string, text?: string, options: TextTaskOptions = {}) => {
      const rules = prompt.trim()
      if (!rules) return Promise.reject(new Error('The instruction is empty'))
      return runTextTask(kind, text, rules, options)
    }

  const correctText = (text: string, options: TextTaskOptions = {}) =>
    runTextTask(
      LlmInstructionKind.CORRECTION,
      text,
      deps.getUserConfig().llm?.tasks.correction.rule,
      options
    )

  const transformationPrompt = promptTask(LlmInstructionKind.TRANSFORMATION)
  const stylingPrompt = promptTask(LlmInstructionKind.STYLING)

  return {
    aiRequest,
    voiceCorrection,
    contextualVoiceCorrection: async (
      text: string,
      signal: AbortSignal,
      replyTo?: string
    ): Promise<unknown> => {
      const rules = voiceCorrectionRules(
        deps.getUserConfig().llm?.tasks.voiceCorrection.rule,
        replyTo
      )
      try {
        const response = await aiRequest('correction', text, {
          instructions: CONTEXTUAL_CORRECTION_INSTRUCTION,
          rules,
          schema: CONTEXTUAL_CORRECTION_SCHEMA,
          notifyError: false,
          signal,
        })
        return CONTEXTUAL_CORRECTION_SCHEMA.parse(JSON.parse(response))
      } catch (error) {
        if (signal.aborted || !canRetryWithoutCorrectionSchema(error))
          throw error
        const fallbackResponse = await aiRequest('correction', text, {
          instructions: `${CONTEXTUAL_CORRECTION_INSTRUCTION}\nReturn a valid raw JSON object with the format: {"edits": [{"old": "...", "new": "...", "reason": "..."}]}`,
          rules,
          notifyError: false,
          signal,
        })
        return CONTEXTUAL_CORRECTION_SCHEMA.parse(
          extractJsonFromResponse(fallbackResponse)
        )
      }
    },
    sendChatMessage,
    generateChatTitle,
    correctText,
    transformationPrompt,
    stylingPrompt,
  }
}
