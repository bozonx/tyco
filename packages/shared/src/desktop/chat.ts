import { isRecord as record } from '../value-guards'
import type {
  ChatAttachment,
  ChatImage,
  ChatMessage,
  ChatToolPermissions,
  OpenMainChatEvent,
} from '../generated/desktop-types'

/**
 * Where a tool call stands: running, waiting for the user's decision, not
 * allowed to run, finished, or failed
 */
export type ChatToolCallState =
  'pending' | 'awaiting-approval' | 'denied' | 'done' | 'error'

/** A source the answer drew on */
export interface ChatSource {
  url: string
  title?: string
  snippet?: string
}

/**
 * One piece of an assistant message, in the order it was produced. `content`
 * stays the answer's text; the parts add the reasoning and the tool steps
 */
export type ChatMessagePart =
  | { type: 'text'; text: string }
  | { type: 'reasoning'; text: string }
  | {
      type: 'tool-call'
      toolCallId: string
      toolName: string
      /**
       * How the chat names the tool: an i18n key of a core tool, or the text a
       * plugin or MCP server gave. The tool's name when neither is set
       */
      labelKey?: string
      label?: string
      /** An Iconify name, e.g. `mdi:clock-outline` */
      icon?: string
      input: unknown
      state: ChatToolCallState
      /** Set while the call waits for the user's decision */
      approvalId?: string
    }
  | {
      type: 'tool-result'
      toolCallId: string
      toolName: string
      /** What the model was given, already cut to the output limit */
      output: string
      isError?: boolean
      isTruncated?: boolean
    }
  | {
      type: 'file'
      /** The id of the file in the chat's storage; never the bytes */
      fileId: string
      mediaType: string
      name?: string
    }
  | { type: 'sources'; sources: ChatSource[] }

export interface ChatParams {
  projectId?: string
  id?: string
  /** The title the chat has in the history */
  title?: string
  /** Initial messages of a live conversation transferred between windows. */
  messages?: ChatMessage[]
  images?: ChatImage[]
  attachments?: ChatAttachment[]
  /** What the user allowed "in this chat", kept with it */
  toolPermissions?: ChatToolPermissions
}

/** Rejects malformed externally delivered chat events before UI side effects. */
export function parseOpenMainChatEvent(value: unknown): OpenMainChatEvent {
  if (
    !record(value) ||
    Object.keys(value).some(
      (key) =>
        ![
          'attachment',
          'question',
          'autoSend',
          'profileId',
          'chatId',
          'newChat',
          'screenshot',
        ].includes(key)
    )
  )
    throw new Error('Invalid main chat event')
  if (value.question != null && typeof value.question !== 'string')
    throw new Error('Invalid chat question')
  if (value.chatId != null && typeof value.chatId !== 'string')
    throw new Error('Invalid chat id')
  if (value.autoSend !== undefined && typeof value.autoSend !== 'boolean')
    throw new Error('Invalid chat submit flag')
  if (value.newChat != null && typeof value.newChat !== 'boolean')
    throw new Error('Invalid new chat flag')
  if (value.screenshot != null) {
    const image = value.screenshot
    if (
      !record(image) ||
      typeof image.id !== 'string' ||
      image.mediaType !== 'image/webp' ||
      ![image.width, image.height, image.size].every(
        (field) =>
          typeof field === 'number' && Number.isSafeInteger(field) && field > 0
      ) ||
      (image.name !== undefined && typeof image.name !== 'string')
    )
      throw new Error('Invalid chat screenshot')
  }
  if (value.attachment != null) {
    const attachment = value.attachment
    if (!record(attachment) || typeof attachment.text !== 'string')
      throw new Error('Invalid chat attachment')
    if (
      attachment.source !== undefined &&
      !['selection', 'editorSelection', 'editorText'].includes(
        String(attachment.source)
      )
    )
      throw new Error('Invalid chat attachment source')
    for (const key of ['name', 'mediaType'])
      if (attachment[key] !== undefined && typeof attachment[key] !== 'string')
        throw new Error('Invalid chat attachment metadata')
  }
  return value as OpenMainChatEvent
}
