import type {
  AddressClass,
  HttpAccess,
  HttpAccessSettings,
  HttpCommandSettings,
  HttpSettings,
  ToolCatalogSettings,
} from '@tyco/shared'

/**
 * The network access and granted secret variables of `http_request`, as the
 * webview decides approvals by them. Rust mirrors the defaults and checks every
 * call again in `services/ai_tools/http_policy.rs`. See
 * `dev_docs/architecture.md`, "The http_request tool"
 */

export const HTTP_METHODS = [
  'GET',
  'HEAD',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
] as const
export type HttpMethod = (typeof HTTP_METHODS)[number]

export const isHttpMethod = (value: string): value is HttpMethod =>
  (HTTP_METHODS as readonly string[]).includes(value)

export const isReadMethod = (method: string) =>
  method === 'GET' || method === 'HEAD'

/** The kinds of destination a context sets its access to */
export const HTTP_ACCESS_KEYS = [
  'internetHttps',
  'internetHttp',
  'localNetwork',
  'loopback',
] as const
export type HttpAccessKey = (typeof HTTP_ACCESS_KEYS)[number]

/** Kept on the device: they mean another machine elsewhere */
export const DEVICE_ACCESS_KEYS: ReadonlySet<HttpAccessKey> = new Set([
  'localNetwork',
  'loopback',
])

export type HttpContextKind = 'profile' | 'aiCommand'

/**
 * A profile asks; a command, where nobody is asked and what it reads may try to
 * steer the model, reaches nothing until its settings allow it. Keep in sync
 * with `own_access` in `http_policy.rs` (`profile-command-access.json`)
 */
const DEFAULTS: Record<HttpContextKind, Record<HttpAccessKey, HttpAccess>> = {
  profile: {
    internetHttps: 'ask',
    internetHttp: 'ask',
    localNetwork: 'ask',
    loopback: 'ask',
  },
  aiCommand: {
    internetHttps: 'off',
    internetHttp: 'off',
    localNetwork: 'off',
    loopback: 'off',
  },
}

export const emptyHttpSettings = (): HttpSettings => ({ access: {} })

export const emptyHttpCommandSettings = (): HttpCommandSettings => ({
  access: {},
  secretVariables: [],
})

/** The access key of a destination; undefined for a blocked one */
export function accessKeyOf(
  isHttps: boolean,
  addressClass: AddressClass
): HttpAccessKey | undefined {
  switch (addressClass) {
    case 'public':
      return isHttps ? 'internetHttps' : 'internetHttp'
    case 'private':
      return 'localNetwork'
    case 'loopback':
      return 'loopback'
    case 'blocked':
      return undefined
  }
}

/**
 * The access a context set, or its default. Nobody answers in an AI command:
 * asking means no there
 */
export function httpAccessSetting(
  kind: HttpContextKind,
  access: HttpAccessSettings | undefined,
  key: HttpAccessKey
): HttpAccess {
  const own = access?.[key] ?? DEFAULTS[kind][key]
  return kind === 'aiCommand' && own === 'ask' ? 'off' : own
}

/** The access of a context to a destination */
export function httpAccessOf(
  kind: HttpContextKind,
  access: HttpAccessSettings | undefined,
  isHttps: boolean,
  addressClass: AddressClass
): HttpAccess {
  const key = accessKeyOf(isHttps, addressClass)
  return key ? httpAccessSetting(kind, access, key) : 'off'
}

/** The access every destination shares, or `mixed` */
export function sharedHttpAccess(
  kind: HttpContextKind,
  access: HttpAccessSettings | undefined
): HttpAccess | 'mixed' {
  const values = new Set(
    HTTP_ACCESS_KEYS.map((key) => httpAccessSetting(kind, access, key))
  )
  return values.size === 1 ? [...values][0] : 'mixed'
}

/** The access with every destination at `value` */
export const withEveryHttpAccess = (value: HttpAccess): HttpAccessSettings =>
  Object.fromEntries(HTTP_ACCESS_KEYS.map((key) => [key, value]))

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/

function classifyIpv4(octets: readonly number[]): AddressClass {
  const [a, b, c] = octets
  if (a === 127) return 'loopback'
  if (
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127)
  )
    return 'private'
  if (
    a === 0 ||
    a >= 224 ||
    (a === 169 && b === 254) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 192 && b === 88 && c === 99) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113)
  )
    return 'blocked'
  return 'public'
}

/** The 8 groups of an IPv6 address as `URL` writes it, or undefined */
function ipv6Groups(text: string): number[] | undefined {
  const [head, tail] = text.includes('::') ? text.split('::') : [text, '']
  const parts = (value: string) => (value ? value.split(':') : [])
  const toNumbers = (items: string[]) => {
    const groups: number[] = []
    for (const item of items) {
      const v4 = IPV4.exec(item)
      if (v4) {
        const [a, b, c, d] = v4.slice(1).map(Number)
        groups.push((a << 8) | b, (c << 8) | d)
      } else groups.push(parseInt(item, 16))
    }
    return groups
  }
  const start = toNumbers(parts(head))
  const end = toNumbers(parts(tail))
  const groups = text.includes('::')
    ? [...start, ...Array(8 - start.length - end.length).fill(0), ...end]
    : start
  return groups.length === 8 && groups.every((g) => g >= 0 && g <= 0xffff)
    ? groups
    : undefined
}

function classifyIpv6(groups: readonly number[]): AddressClass {
  const v4 = (high: number, low: number) =>
    classifyIpv4([high >> 8, high & 0xff, low >> 8, low & 0xff])
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff)
    return v4(g6, g7)
  if (g0 === 0x64 && g1 === 0xff9b && !g2 && !g3 && !g4 && !g5)
    return v4(g6, g7)
  if (g0 === 0x2002) return v4(g1, g2)
  if (g0 === 0x2001 && g1 === 0) return v4(~g6 & 0xffff, ~g7 & 0xffff)
  if (groups.slice(0, 7).every((g) => g === 0) && g7 === 1) return 'loopback'
  if ((g0 & 0xfe00) === 0xfc00) return 'private'
  const isGlobal =
    (g0 & 0xe000) === 0x2000 && !(g0 === 0x2001 && (g1 === 0xdb8 || g1 < 0x200))
  return isGlobal ? 'public' : 'blocked'
}

/**
 * The class a URL host is assumed to have without resolving it, as Rust assumes
 * it: an IP literal's own, `localhost` this computer, any other name the
 * internet
 */
export function assumedClassOfHost(hostname: string): AddressClass {
  const host = hostname.toLowerCase().replace(/\.$/, '')
  const v4 = IPV4.exec(host)
  if (v4) return classifyIpv4(v4.slice(1).map(Number))
  if (host.startsWith('[') && host.endsWith(']')) {
    const groups = ipv6Groups(host.slice(1, -1))
    return groups ? classifyIpv6(groups) : 'blocked'
  }
  if (host === 'localhost' || host.endsWith('.localhost')) return 'loopback'
  return 'public'
}

/** `scheme://host[:port]` of a URL, as Rust's `origin_of` writes it */
export function originOfUrl(url: URL): string {
  return `${url.protocol}//${url.host}`
}

/** The normalized origin of a value, or undefined when it is not one */
export function normalizedOrigin(value: string): string | undefined {
  try {
    const url = new URL(value.trim())
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
    if (url.username || url.password) return undefined
    if ((url.pathname !== '/' && url.pathname !== '') || url.search)
      return undefined
    if (url.hash) return undefined
    return originOfUrl(url)
  } catch {
    return undefined
  }
}

/**
 * The origin typed for a secret variable of an AI command, `https://` assumed
 * when no scheme is given; an empty text gives `null`, one that is not an
 * origin undefined
 */
export function typedHttpOrigin(text: string): string | null | undefined {
  const trimmed = text.trim()
  if (!trimmed) return null
  return normalizedOrigin(
    trimmed.includes('://') ? trimmed : `https://${trimmed}`
  )
}

/**
 * The effective access of a context: the shared part with the device's on top,
 * which decides the local destinations
 */
export function mergedHttpAccess(
  shared: HttpAccessSettings | undefined,
  device: HttpAccessSettings | undefined
): HttpAccessSettings {
  const {
    localNetwork: _localNetwork,
    loopback: _loopback,
    ...access
  } = shared ?? {}
  return {
    ...access,
    ...(device?.localNetwork ? { localNetwork: device.localNetwork } : {}),
    ...(device?.loopback ? { loopback: device.loopback } : {}),
  }
}

/** The device part of a context in the catalog settings */
export function deviceHttpAccess(
  catalog: ToolCatalogSettings | undefined,
  group: 'profiles' | 'commands',
  id: string
): HttpAccessSettings | undefined {
  return catalog?.httpLocal?.[group]?.[id]?.access
}

/**
 * The access split into the shared part and the device's, the device part as
 * `tools.httpLocal` keeps it; undefined when it holds nothing. Preserves any
 * existing device-local `chatApprovals` when `existingDevice` is passed.
 */
export function splitHttpAccess(
  access: HttpAccessSettings,
  existingDevice?: HttpSettings
): { shared: HttpAccessSettings; device: HttpSettings | undefined } {
  const { localNetwork, loopback, ...shared } = access
  const deviceAccess = {
    ...(localNetwork ? { localNetwork } : {}),
    ...(loopback ? { loopback } : {}),
  }
  const chatApprovals = existingDevice?.chatApprovals
  const device: HttpSettings = {
    access: deviceAccess,
    ...(chatApprovals?.length ? { chatApprovals } : {}),
  }
  return { shared, device: isEmptyHttpSettings(device) ? undefined : device }
}

/** Whether profile settings hold nothing but the defaults */
export const isEmptyHttpSettings = (settings: HttpSettings | undefined) =>
  !settings ||
  (Object.keys(settings.access).length === 0 &&
    settings.pickedSecretVariableIds === undefined &&
    !settings.chatApprovals?.length)

/** Whether command settings hold nothing but the defaults */
export const isEmptyHttpCommandSettings = (
  settings: HttpCommandSettings | undefined
) =>
  !settings ||
  (Object.keys(settings.access).length === 0 &&
    settings.secretVariables.length === 0)

/**
 * Whether `variableId` is given to the profile's chats: only a picked secret
 * variable is, none by default
 */
export const isSecretVariablePicked = (
  settings: HttpSettings | undefined,
  variableId: string
) => settings?.pickedSecretVariableIds?.includes(variableId) ?? false

/** The profile HTTP settings with the secret variables picked; none clears */
export function withPickedSecretVariables(
  settings: HttpSettings | undefined,
  variableIds: readonly string[]
): HttpSettings {
  const { pickedSecretVariableIds: _previous, ...current } =
    settings ?? emptyHttpSettings()
  return variableIds.length
    ? { ...current, pickedSecretVariableIds: [...new Set(variableIds)] }
    : current
}

/**
 * The command settings with the secret variable `variableId` given out for
 * `origin`, or taken back when `origin` is undefined
 */
export function withCommandSecretVariable(
  settings: HttpCommandSettings | undefined,
  variableId: string,
  origin: string | undefined
): HttpCommandSettings {
  const current = settings ?? emptyHttpCommandSettings()
  const index = current.secretVariables.findIndex(
    (grant) => grant.variableId === variableId
  )
  const others = current.secretVariables.filter((_, at) => at !== index)
  if (origin === undefined) return { ...current, secretVariables: others }
  const grant = { variableId, origin }
  return {
    ...current,
    secretVariables:
      index === -1
        ? [...others, grant]
        : current.secretVariables.map((item, at) =>
            at === index ? grant : item
          ),
  }
}
