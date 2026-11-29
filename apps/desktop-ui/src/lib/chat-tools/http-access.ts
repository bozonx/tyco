import type {
  AddressClass,
  HttpAccess,
  HttpRule,
  HttpSettings,
  ToolCatalogSettings,
} from '@tyco/shared'

/**
 * The network access, rules and granted secret variables of `http_request`, as
 * the webview decides approvals by them. Rust mirrors the defaults and checks
 * every call again in `services/ai_tools/http_policy.rs`. See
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

const DEFAULTS: Record<HttpContextKind, Record<HttpAccessKey, HttpAccess>> = {
  profile: {
    internetHttps: 'regular',
    internetHttp: 'askEach',
    localNetwork: 'askEach',
    loopback: 'askEach',
  },
  aiCommand: {
    internetHttps: 'regular',
    internetHttp: 'off',
    localNetwork: 'off',
    loopback: 'off',
  },
}

export const emptyHttpSettings = (): HttpSettings => ({
  access: {},
  rules: [],
  secretVariableIds: [],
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

/** The access a context set, or its default */
export function httpAccessSetting(
  kind: HttpContextKind,
  settings: HttpSettings | undefined,
  key: HttpAccessKey
): HttpAccess {
  const own = settings?.access[key] ?? DEFAULTS[kind][key]
  // nobody answers in a command: asking means no
  return kind === 'aiCommand' && own === 'askEach' ? 'off' : own
}

/** The access of a context to a destination */
export function httpAccessOf(
  kind: HttpContextKind,
  settings: HttpSettings | undefined,
  isHttps: boolean,
  addressClass: AddressClass
): HttpAccess {
  const key = accessKeyOf(isHttps, addressClass)
  return key ? httpAccessSetting(kind, settings, key) : 'off'
}

/** Whether a rule allows `method` at `origin` of `addressClass` */
export const ruleMatches = (
  rule: HttpRule,
  method: string,
  origin: string,
  addressClass: AddressClass
) =>
  rule.origin === origin &&
  rule.methods.includes(method) &&
  (rule.addressClass === undefined || rule.addressClass === addressClass)

export const hasRuleFor = (
  settings: HttpSettings | undefined,
  method: string,
  origin: string,
  addressClass: AddressClass
) =>
  (settings?.rules ?? []).some((rule) =>
    ruleMatches(rule, method, origin, addressClass)
  )

/** Whether any rule names the origin: it has leak consent */
export const hasAnyRuleAt = (
  settings: HttpSettings | undefined,
  origin: string
) => (settings?.rules ?? []).some((rule) => rule.origin === origin)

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

/** Whether a host only means something on this device */
export function isDeviceLocalHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '')
  if (IPV4.test(host) || host.startsWith('['))
    return ['loopback', 'private'].includes(assumedClassOfHost(host))
  return !host.includes('.') || assumedClassOfHost(host) === 'loopback'
}

/** `scheme://host[:port]` of a URL, as Rust's `origin_of` writes it */
export function originOfUrl(url: URL): string {
  return `${url.protocol}//${url.host}`
}

export const isDeviceLocalOrigin = (origin: string) => {
  try {
    return isDeviceLocalHost(new URL(origin).hostname)
  } catch {
    return false
  }
}

/**
 * Whether a rule belongs to the device: its origin is local, or it was given
 * for this computer or the local network. Rust has `is_device_local_rule`
 */
export const isDeviceLocalRule = (rule: HttpRule) =>
  isDeviceLocalOrigin(rule.origin) ||
  rule.addressClass === 'loopback' ||
  rule.addressClass === 'private'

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
 * The effective settings of a context: the shared part with the device's on
 * top, which decides the local destinations
 */
export function mergedHttpSettings(
  shared: HttpSettings | undefined,
  device: HttpSettings | undefined
): HttpSettings {
  const {
    localNetwork: _localNetwork,
    loopback: _loopback,
    ...access
  } = shared?.access ?? {}
  return {
    access: {
      ...access,
      ...(device?.access.localNetwork
        ? { localNetwork: device.access.localNetwork }
        : {}),
      ...(device?.access.loopback ? { loopback: device.access.loopback } : {}),
    },
    rules: [...(shared?.rules ?? []), ...(device?.rules ?? [])],
    // the variables are granted in the shared part only
    secretVariableIds: [...(shared?.secretVariableIds ?? [])],
  }
}

/** The device part of a context in the catalog settings */
export function deviceHttpSettings(
  catalog: ToolCatalogSettings | undefined,
  group: 'profiles' | 'commands',
  id: string
): HttpSettings | undefined {
  return catalog?.httpLocal?.[group]?.[id]
}

/** The settings split into the shared part and the device's */
export function splitHttpSettings(settings: HttpSettings): {
  shared: HttpSettings
  device: HttpSettings
} {
  const { localNetwork, loopback, ...access } = settings.access
  return {
    shared: {
      access,
      rules: settings.rules.filter((rule) => !isDeviceLocalRule(rule)),
      secretVariableIds: settings.secretVariableIds,
    },
    device: {
      access: {
        ...(localNetwork ? { localNetwork } : {}),
        ...(loopback ? { loopback } : {}),
      },
      rules: settings.rules.filter((rule) => isDeviceLocalRule(rule)),
      secretVariableIds: [],
    },
  }
}

/** Whether settings hold nothing but the defaults */
export const isEmptyHttpSettings = (settings: HttpSettings | undefined) =>
  !settings ||
  (Object.keys(settings.access).length === 0 &&
    settings.rules.length === 0 &&
    settings.secretVariableIds.length === 0)

/** The settings with a rule allowing `methods` at `origin` of its class */
export function withHttpRule(
  settings: HttpSettings | undefined,
  rule: HttpRule
): HttpSettings {
  const current = settings ?? emptyHttpSettings()
  const sameIndex = current.rules.findIndex(
    (item) =>
      item.origin === rule.origin && item.addressClass === rule.addressClass
  )
  if (sameIndex === -1) return { ...current, rules: [...current.rules, rule] }
  const same = current.rules[sameIndex]
  const methods = HTTP_METHODS.filter(
    (method) => same.methods.includes(method) || rule.methods.includes(method)
  )
  return {
    ...current,
    rules: current.rules.map((item, index) =>
      index === sameIndex ? { ...item, methods } : item
    ),
  }
}

/** The settings without the rule at `index` */
export const withoutHttpRule = (
  settings: HttpSettings,
  index: number
): HttpSettings => ({
  ...settings,
  rules: settings.rules.filter((_, at) => at !== index),
})

/** The settings with the secret variable `variableId` granted or not */
export function withSecretVariable(
  settings: HttpSettings | undefined,
  variableId: string,
  isGranted: boolean
): HttpSettings {
  const current = settings ?? emptyHttpSettings()
  const others = current.secretVariableIds.filter((id) => id !== variableId)
  return {
    ...current,
    secretVariableIds: isGranted ? [...others, variableId] : others,
  }
}
