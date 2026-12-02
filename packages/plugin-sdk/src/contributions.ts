import {
  MAX_TOOL_SCHEMA_PROPERTIES,
  hasContributionIdFormat,
} from './package-format.js'
import { isRecord } from './value-guards.js'
import type {
  OperationResult,
  ParseResult,
  OperationConfigPreview,
} from './operations.js'

/** Check untrusted registration data before it reaches a host registry. */
export function validateContribution(
  value: unknown,
  kind: 'action' | 'edit' | 'toolbar' | 'tool' | 'chatTool'
): void {
  if (
    !isRecord(value) ||
    typeof value.id !== 'string' ||
    !hasContributionIdFormat(value.id)
  )
    throw new Error(`Invalid ${kind} ID`)
  for (const field of [
    'name',
    'label',
    'labelKey',
    'icon',
    'tooltip',
    'tooltipKey',
    'hint',
    'preferredKey',
    'description',
    'descriptionKey',
    'defaultPhrasesKey',
    'voicePhrasesKey',
  ])
    if (value[field] !== undefined && typeof value[field] !== 'string')
      throw new Error(`Invalid contribution ${field}`)
  for (const field of [
    'disabled',
    'selectionOnly',
    'useFullEditorText',
    'preserveWhitespace',
    'canSelectPlatforms',
    'canCreateCommand',
  ])
    if (value[field] !== undefined && typeof value[field] !== 'boolean')
      throw new Error(`Invalid contribution ${field}`)
  if (
    value.order !== undefined &&
    (typeof value.order !== 'number' || !Number.isFinite(value.order))
  )
    throw new Error('Invalid contribution order')
  if (kind === 'toolbar') {
    if (
      value.position !== undefined &&
      !['left', 'right'].includes(String(value.position))
    )
      throw new Error('Invalid toolbar position')
  }
  if (
    (kind === 'toolbar' || kind === 'action') &&
    value.operationId !== undefined
  ) {
    if (
      typeof value.operationId !== 'string' ||
      !hasContributionIdFormat(value.operationId) ||
      value.action !== undefined
    )
      throw new Error(`Invalid ${kind} tool reference`)
    return
  }
  if (kind === 'chatTool') return
  if (kind !== 'tool' && typeof value.action !== 'function')
    throw new Error('Missing plugin callback')
}

/** Longest description of a chat tool for the model */
export const MAX_CHAT_TOOL_DESCRIPTION_LENGTH = 2000

/**
 * Checks a chat tool of a plugin: a description for the model, an input schema,
 * the annotations it may give and a callback. A plugin with `notes` or
 * `browser` reaches past the app, so its tools may not deny `openWorldHint`;
 * one with `editor` changes the user's data, so they may not claim
 * `readOnlyHint`
 */
export function validateToolAnnotations(
  value: unknown,
  capabilities: readonly string[]
): void {
  const annotations = value ?? {}
  if (
    !isRecord(annotations) ||
    Object.entries(annotations).some(([key, hint]) =>
      key === 'title'
        ? typeof hint !== 'string'
        : !CHAT_TOOL_HINTS.includes(key) || typeof hint !== 'boolean'
    )
  )
    throw new Error('Invalid chat tool annotations')
  if (
    annotations.openWorldHint === false &&
    capabilities.some((capability) =>
      EXTERNAL_CAPABILITIES.includes(capability)
    )
  )
    throw new Error(
      'A chat tool of a plugin with notes or browser cannot deny openWorldHint'
    )
  // the editor holds text the user did not give to the chat, and its edits
  // change the user's data
  if (annotations.readOnlyHint === true && capabilities.includes('editor'))
    throw new Error(
      'A chat tool of a plugin with editor cannot claim readOnlyHint'
    )
}

export function validateChatToolContribution(
  value: unknown,
  capabilities: readonly string[]
): void {
  validateContribution(value, 'chatTool')
  const tool = value as Record<string, unknown>
  if (typeof tool.labelKey !== 'string' || !tool.labelKey)
    throw new Error('Missing chat tool label')
  if (
    typeof tool.description !== 'string' ||
    !tool.description.trim() ||
    tool.description.length > MAX_CHAT_TOOL_DESCRIPTION_LENGTH
  )
    throw new Error('Invalid chat tool description')
  validateOperationSchema(tool.inputSchema)
  validateToolAnnotations(tool.annotations, capabilities)
  if (typeof tool.run !== 'function') throw new Error('Missing chat tool run')
}

/** The MCP tool hints a chat tool may give, besides its `title` */
const CHAT_TOOL_HINTS: readonly string[] = [
  'readOnlyHint',
  'destructiveHint',
  'idempotentHint',
  'openWorldHint',
]

/** The capabilities that reach past the app's data */
const EXTERNAL_CAPABILITIES: readonly string[] = ['notes', 'browser']

export function validateOperationResult(
  value: unknown
): asserts value is OperationResult {
  if (!isRecord(value) || typeof value.ok !== 'boolean')
    throw new Error('Invalid plugin tool result')
  for (const field of ['messageKey', 'message', 'content'])
    if (value[field] !== undefined && typeof value[field] !== 'string')
      throw new Error(`Invalid tool result ${field}`)
  for (const field of ['cancelled', 'keepWindow', 'isCommitted'])
    if (value[field] !== undefined && typeof value[field] !== 'boolean')
      throw new Error(`Invalid tool result ${field}`)
  if (
    value.level !== undefined &&
    !['info', 'warn', 'error', 'success'].includes(String(value.level))
  )
    throw new Error('Invalid tool result level')
  if (value.meta !== undefined && !isRecord(value.meta))
    throw new Error('Invalid tool result metadata')
}

/**
 * What a run reports when its call was cancelled while it ran: nothing, unless
 * it already changed something outside the app (`isCommitted`). Its output is
 * dropped either way.
 */
export function cancelledOperationResult(result: unknown): OperationResult {
  if (isRecord(result) && result.ok === true && result.isCommitted === true) {
    validateOperationResult(result)
    return Object.fromEntries(
      Object.entries(result).filter(([key]) => key !== 'content')
    ) as unknown as OperationResult
  }
  return { ok: false, cancelled: true }
}

/** Bounds of a settings preview, which the host renders as it is. */
export const MAX_PREVIEW_ISSUES = 32
export const MAX_PREVIEW_SAMPLES = 8
export const MAX_PREVIEW_SAMPLE_LENGTH = 65_536

export function validateOperationConfigPreview(
  value: unknown
): asserts value is OperationConfigPreview {
  if (!isRecord(value)) throw new Error('Invalid tool config preview')
  if (value.issues !== undefined) {
    if (
      !Array.isArray(value.issues) ||
      value.issues.length > MAX_PREVIEW_ISSUES
    )
      throw new Error('Invalid tool config issues')
    for (const issue of value.issues)
      if (
        !isRecord(issue) ||
        typeof issue.messageKey !== 'string' ||
        (issue.params !== undefined &&
          (!isRecord(issue.params) ||
            Object.values(issue.params).some(
              (param) => typeof param !== 'string' && typeof param !== 'number'
            )))
      )
        throw new Error('Invalid tool config issue')
  }
  if (
    value.samples !== undefined &&
    (!Array.isArray(value.samples) ||
      value.samples.length > MAX_PREVIEW_SAMPLES ||
      value.samples.some(
        (sample) =>
          typeof sample !== 'string' ||
          sample.length > MAX_PREVIEW_SAMPLE_LENGTH
      ))
  )
    throw new Error('Invalid tool config samples')
}

export function validateParseResult(
  value: unknown
): asserts value is ParseResult {
  if (!isRecord(value) || typeof value.ok !== 'boolean')
    throw new Error('Invalid plugin parse result')
  if (value.ok && !isRecord(value.input))
    throw new Error('Invalid plugin parsed input')
  for (const field of ['messageKey', 'message', 'summary'])
    if (value[field] !== undefined && typeof value[field] !== 'string')
      throw new Error(`Invalid parse result ${field}`)
}

export function validateOperationSchema(value: unknown, depth = 0): void {
  if (!isRecord(value) || depth > 16)
    throw new Error('Invalid tool input schema')
  if (
    value.type !== undefined &&
    !['object', 'string', 'number', 'integer', 'boolean', 'array'].includes(
      String(value.type)
    )
  )
    throw new Error('Invalid tool schema type')
  if (value.properties !== undefined) {
    if (
      !isRecord(value.properties) ||
      Object.keys(value.properties).length > MAX_TOOL_SCHEMA_PROPERTIES
    )
      throw new Error('Invalid tool schema properties')
    for (const schema of Object.values(value.properties))
      validateOperationSchema(schema, depth + 1)
  }
  if (
    value.required !== undefined &&
    (!Array.isArray(value.required) ||
      value.required.some((key) => typeof key !== 'string'))
  )
    throw new Error('Invalid tool schema required fields')
  if (value.enum !== undefined && !Array.isArray(value.enum))
    throw new Error('Invalid tool schema enum')
  if (value.items !== undefined) validateOperationSchema(value.items, depth + 1)
}
