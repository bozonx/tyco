import { errorMessage } from '@tyco/shared/value-guards'
import type { FetchFunction } from '@bozonx/ai-kit'
import {
  ACTION_TEXT_PLACEHOLDER,
  ACTION_SELECTION_PLACEHOLDER,
  SECRET_REF_PREFIX,
  substituteVariables,
  variableReferences,
  type SubstitutionOptions,
  type VariableConfig,
  type VariablePlace,
  type VariableValues,
  type WebhookOperationConfig,
} from '@tyco/shared'

import type { SecretMarker, TauriRequestInit } from '../net/tauri-fetch'

const MAX_LOG_RESPONSE_CHARS = 4096
/** How much of an error response the failure message quotes */
const MAX_ERROR_BODY_CHARS = 200

/** Writes a webhook call of the command `name` to the action log */
export type WebhookCallLog = (name: string, details: string) => Promise<void>

/** A webhook to call: the settings of the tool and who calls it */
export interface WebhookTarget extends WebhookOperationConfig {
  /** The id of the command */
  id: string
  name: string
  isOutputLogged?: boolean
}

/**
 * A webhook that cannot be sent as configured on this device; `messageKey`
 * tells the user why, `message` adds the details (e.g. variable names)
 */
export class WebhookConfigError extends Error {
  constructor(
    readonly messageKey: string,
    message: string
  ) {
    super(message)
    this.name = 'WebhookConfigError'
  }
}

/**
 * `template` filled for `place`; a variable without a value here stops the
 * request, see `substituteVariables`
 */
function filled(
  template: string,
  variables: VariableValues,
  place: VariablePlace,
  text: string | null,
  selectionText?: string | null,
  options?: SubstitutionOptions
): string {
  const result = substituteVariables(
    template,
    variables,
    place,
    text,
    selectionText,
    options
  )
  if (result.ok) return result.value
  if ('secretName' in result)
    throw new WebhookConfigError(
      'toast.secretVariableNotAllowed',
      result.secretName
    )
  if ('cycles' in result)
    throw new Error(`Cyclic variable references: ${result.cycles.join(', ')}`)
  if (result.missing.length)
    throw new WebhookConfigError(
      'toast.variablesNotSet',
      result.missing.join(', ')
    )
  throw new Error(
    `The value of the variable ${(result as { invalidName: string }).invalidName} cannot go into a header`
  )
}

function isJson(value: string): boolean {
  try {
    JSON.parse(value)
    return true
  } catch {
    return false
  }
}

/**
 * Puts a marker made up for this request in place of each secret variable of
 * the URL or the body; the proxy fills in the value. The text of the request
 * cannot guess a marker, so a reference in it is never filled
 */
function createSecretMarkers(createMarker: () => string) {
  const secrets: SecretMarker[] = []
  const markerOf = (ref: string, isJson: boolean): string => {
    const secretId = ref.slice(SECRET_REF_PREFIX.length)
    const known = secrets.find(
      (secret) => secret.secretId === secretId && secret.isJson === isJson
    )
    if (known) return known.marker
    const marker = createMarker()
    secrets.push({ marker, secretId, isJson })
    return marker
  }
  return { secrets, markerOf }
}

/**
 * A marker of a secret: random, of the characters JSON and a URL keep as they
 * are
 */
const randomSecretMarker = (): string =>
  `tyco-secret-marker-${crypto.randomUUID().replaceAll('-', '')}`

/**
 * The request for `text`; the text goes only where `{{TEXT}}` stands, and
 * `null` is a call without text. A secret variable goes into a header as its
 * reference, into the URL as a marker of `init.urlSecrets` and into the body as
 * one of `init.bodySecrets`: the proxy puts the values in
 */
export function buildWebhookRequest(
  target: WebhookTarget,
  text: string | null,
  variables: VariableValues = {},
  selectionText?: string | null,
  createMarker: () => string = randomSecretMarker
): {
  url: string
  init: TauriRequestInit & { headers: Record<string, string> }
} {
  const method = target.method || 'POST'
  const urlSecrets = createSecretMarkers(createMarker)
  const url = filled(
    target.url.trim(),
    variables,
    'webhookUrl',
    text,
    selectionText,
    { secretMarker: urlSecrets.markerOf }
  )
  const bodySecrets = createSecretMarkers(createMarker)

  const headers: Record<string, string> = { 'user-agent': 'Tyco-Desktop' }
  let body: string | undefined
  if (method === 'POST') {
    const rawTemplate = target.payloadTemplate ?? ''
    const template = rawTemplate.trim()
    body = !template
      ? JSON.stringify({
          action: target.name || target.id,
          timestamp: Date.now(),
          source: 'tyco',
        })
      : filled(rawTemplate, variables, 'json', text, selectionText, {
          secretMarker: bodySecrets.markerOf,
        })
    headers['content-type'] =
      template !== ACTION_TEXT_PLACEHOLDER &&
      template !== ACTION_SELECTION_PLACEHOLDER &&
      isJson(body)
        ? 'application/json; charset=utf-8'
        : 'text/plain; charset=utf-8'
  }

  for (const [name, value] of Object.entries(target.headers ?? {})) {
    if (!name.trim()) continue
    headers[name.trim().toLowerCase()] = filled(
      value,
      variables,
      'header',
      null
    )
  }

  return {
    url,
    init: {
      method,
      headers,
      body,
      ...(urlSecrets.secrets.length ? { urlSecrets: urlSecrets.secrets } : {}),
      ...(bodySecrets.secrets.length
        ? { bodySecrets: bodySecrets.secrets }
        : {}),
    },
  }
}

/**
 * Whether the webhook sends a secret variable over plain HTTP (allowed, but
 * warned about in the editor). When `variableValues` are given, a URL starting
 * with an ordinary variable is resolved on this device too
 */
export function webhookSendsSecretOverHttp(
  config: WebhookOperationConfig,
  variables: readonly VariableConfig[],
  variableValues?: VariableValues
): boolean {
  let effectiveUrl = config.url.trim()
  if (variableValues && !/^https?:\/\//i.test(effectiveUrl)) {
    const resolved = substituteVariables(
      effectiveUrl,
      variableValues,
      'webhookUrl'
    )
    if (resolved.ok) effectiveUrl = resolved.value.trim()
  }
  if (!/^http:\/\//i.test(effectiveUrl)) return false
  const templates = [
    config.url,
    ...Object.values(config.headers ?? {}),
    ...((config.method || 'POST') === 'POST'
      ? [config.payloadTemplate ?? '']
      : []),
  ]
  const secretNames = new Set(
    variables.filter((item) => item.isSecret).map((item) => item.name)
  )
  return templates
    .flatMap(variableReferences)
    .some((name) => secretNames.has(name))
}

/**
 * The text a webhook answered with: the `text` field of a JSON object, or the
 * body
 */
export function webhookResultText(body: string): string {
  try {
    const parsed: unknown = JSON.parse(body)
    if (
      parsed &&
      typeof parsed === 'object' &&
      typeof (parsed as { text?: unknown }).text === 'string'
    ) {
      return (parsed as { text: string }).text
    }
  } catch {
    // not JSON
  }
  return body
}

/**
 * `text` with every URL cut down to its origin: a path or a query may hold
 * credentials or the text itself
 */
function redactUrls(text: string): string {
  return text.replace(/\b[a-z][a-z\d+.-]*:\/\/[^\s'"<>]+/gi, (match) => {
    try {
      return new URL(match).origin
    } catch {
      return '[URL]'
    }
  })
}

/** The start of an error response on one line, for the failure message */
function errorBodyExcerpt(body: string): string {
  const line = body.replace(/\s+/g, ' ').trim()
  return line.length > MAX_ERROR_BODY_CHARS
    ? `${line.slice(0, MAX_ERROR_BODY_CHARS)}…`
    : line
}

/**
 * Sends the text; resolves with the response body. There is no time limit of
 * its own: the caller shows the run and cancels it through `signal`, on the
 * shared command run limit as well
 */
export async function executeWebhook(
  target: WebhookTarget,
  text: string | null,
  fetchFn: FetchFunction,
  logFn?: WebhookCallLog,
  signal?: AbortSignal,
  variables: VariableValues = {},
  selectionText?: string | null
): Promise<string> {
  const { url, init } = buildWebhookRequest(
    target,
    text,
    variables,
    selectionText
  )
  // Paths and query strings can contain webhook credentials.
  let origin = '[invalid URL]'
  try {
    origin = new URL(url).origin
  } catch {
    // A secret variable may hold the whole address; the proxy fills it in.
    // Other invalid URLs are rejected by the transport.
    if (init.urlSecrets?.some((secret) => url.startsWith(secret.marker)))
      origin = '[secret URL]'
  }
  const logPrefix = `Origin: ${origin}\nMethod: ${init.method}`
  // failures are logged always, like those of commands
  const log = async (details: string, failed: boolean) => {
    if (target.isOutputLogged || failed) {
      try {
        await logFn?.(target.name || 'Webhook', details)
      } catch {
        // Logging must never change the outcome of an external action.
      }
    }
  }

  let response: Response
  let responseText: string
  try {
    response = await fetchFn(url, { ...init, signal })
    responseText =
      typeof response.text === 'function' ? await response.text() : ''
  } catch (error) {
    const message = errorMessage(error)
    await log(
      signal?.aborted
        ? `${logPrefix}\nCancelled`
        : `${logPrefix}\nError: ${redactUrls(message)}`,
      true
    )
    // the message goes to toasts and the run log: a URL in it may carry a
    // token in its path or query
    throw new Error(redactUrls(message), { cause: error })
  }

  const loggedResponse = target.isOutputLogged
    ? `\nResponse:\n${responseText.slice(0, MAX_LOG_RESPONSE_CHARS)}${
        responseText.length > MAX_LOG_RESPONSE_CHARS ? '\n[truncated]' : ''
      }`
    : ''
  await log(
    `${logPrefix}\nStatus: ${response.status}${loggedResponse}`,
    !response.ok
  )
  if (!response.ok) {
    const excerpt = redactUrls(errorBodyExcerpt(responseText))
    throw new Error(
      `HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ''}${excerpt ? `: ${excerpt}` : ''}`
    )
  }
  return responseText
}
