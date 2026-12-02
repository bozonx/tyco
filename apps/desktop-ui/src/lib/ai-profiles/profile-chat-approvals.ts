import type {
  AddressClass,
  HttpOriginApproval,
  HttpSettings,
  ProfileChatApprovals,
  ProfileFilesAccess,
  ToolCatalogSettings,
} from '@tyco/shared'

import {
  emptyHttpSettings,
  isEmptyHttpSettings,
} from '../chat-tools/http-access'
import {
  mergeHttpOriginApproval,
  removeHttpOriginApproval,
} from '../chat-tools/http-origin-approval'

const PROFILE_FILES_ORDER: readonly ProfileFilesAccess[] = [
  'readAndCreate',
  'write',
  'full',
]

/** The effective access to `workspace/` in chat; defaults to `readAndCreate` */
export const effectiveProfileFilesAccess = (
  access: ProfileFilesAccess | undefined
): ProfileFilesAccess => access ?? 'readAndCreate'

/** Raises `workspace/` access to at least `target`, never lowering it */
export function raisedProfileFilesAccess(
  current: ProfileFilesAccess | undefined,
  target: 'write' | 'full'
): ProfileFilesAccess {
  const effective = effectiveProfileFilesAccess(current)
  return PROFILE_FILES_ORDER.indexOf(target) >
    PROFILE_FILES_ORDER.indexOf(effective)
    ? target
    : effective
}

/** Whether an HTTP origin approval belongs on the device (`tools.httpLocal`) */
export const isDeviceHttpApproval = (
  approval: Pick<HttpOriginApproval, 'addressClass'>
): boolean =>
  approval.addressClass === 'private' || approval.addressClass === 'loopback'

/** Whether `ProfileChatApprovals` holds no remembered rules */
export const isEmptyProfileChatApprovals = (
  approvals: ProfileChatApprovals | undefined
): boolean =>
  !approvals || (!approvals.http?.length && !approvals.leakTargets?.length)

/**
 * Combined remembered HTTP origin approvals: shared (`public`) + device
 * (`private`/`loopback`)
 */
export function mergedProfileHttpApprovals(
  shared: ProfileChatApprovals | undefined,
  device: HttpSettings | undefined
): HttpOriginApproval[] {
  return [...(shared?.http ?? []), ...(device?.chatApprovals ?? [])]
}

/** Device-local HTTP approvals for a profile from `UserConfig.tools.httpLocal` */
export function deviceProfileHttpSettings(
  catalog: ToolCatalogSettings | undefined,
  profileId: string
): HttpSettings | undefined {
  return catalog?.httpLocal?.profiles?.[profileId]
}

/**
 * Adds/merges an `HttpOriginApproval` into the right bucket by `addressClass`:
 * `public` goes to `AiProfile.chatApprovals.http`, while `private`/`loopback`
 * go to `tools.httpLocal.profiles.<id>.chatApprovals`.
 */
export function withAddedProfileHttpApproval(
  shared: ProfileChatApprovals | undefined,
  device: HttpSettings | undefined,
  approval: HttpOriginApproval
): {
  shared: ProfileChatApprovals | undefined
  device: HttpSettings | undefined
} {
  if (isDeviceHttpApproval(approval)) {
    const nextList = mergeHttpOriginApproval(
      device?.chatApprovals ?? [],
      approval
    )
    const nextDevice: HttpSettings = {
      ...(device ?? emptyHttpSettings()),
      chatApprovals: nextList,
    }
    return { shared, device: nextDevice }
  }
  const nextHttp = mergeHttpOriginApproval(shared?.http ?? [], approval)
  const nextShared: ProfileChatApprovals = { ...(shared ?? {}), http: nextHttp }
  return { shared: nextShared, device }
}

/**
 * Removes an `HttpOriginApproval` from either the shared profile or the
 * device-local settings, returning `undefined` when a bucket becomes empty.
 */
export function withRemovedProfileHttpApproval(
  shared: ProfileChatApprovals | undefined,
  device: HttpSettings | undefined,
  origin: string,
  addressClass: AddressClass
): {
  shared: ProfileChatApprovals | undefined
  device: HttpSettings | undefined
} {
  if (isDeviceHttpApproval({ addressClass })) {
    const nextList = removeHttpOriginApproval(
      device?.chatApprovals ?? [],
      origin,
      addressClass
    )
    const { chatApprovals: _prev, ...rest } = device ?? emptyHttpSettings()
    const nextDevice: HttpSettings = {
      ...rest,
      ...(nextList.length ? { chatApprovals: nextList } : {}),
    }
    return {
      shared,
      device: isEmptyHttpSettings(nextDevice) ? undefined : nextDevice,
    }
  }
  const nextHttp = removeHttpOriginApproval(
    shared?.http ?? [],
    origin,
    addressClass
  )
  const { http: _prev, ...rest } = shared ?? {}
  const nextShared: ProfileChatApprovals = {
    ...rest,
    ...(nextHttp.length ? { http: nextHttp } : {}),
  }
  return {
    shared: isEmptyProfileChatApprovals(nextShared) ? undefined : nextShared,
    device,
  }
}

/** Adds a leak target to `AiProfile.chatApprovals.leakTargets` (deduplicated) */
export function withAddedProfileLeakTarget(
  shared: ProfileChatApprovals | undefined,
  target: string
): ProfileChatApprovals {
  const trimmed = target.trim()
  const existing = shared?.leakTargets ?? []
  if (!trimmed || existing.includes(trimmed)) {
    return shared ?? {}
  }
  return { ...(shared ?? {}), leakTargets: [...existing, trimmed] }
}

/** Removes a leak target from `AiProfile.chatApprovals.leakTargets` */
export function withRemovedProfileLeakTarget(
  shared: ProfileChatApprovals | undefined,
  target: string
): ProfileChatApprovals | undefined {
  const nextTargets = (shared?.leakTargets ?? []).filter(
    (item) => item !== target
  )
  const { leakTargets: _prev, ...rest } = shared ?? {}
  const nextShared: ProfileChatApprovals = {
    ...rest,
    ...(nextTargets.length ? { leakTargets: nextTargets } : {}),
  }
  return isEmptyProfileChatApprovals(nextShared) ? undefined : nextShared
}

/**
 * Returns an updated `ToolCatalogSettings` with the profile's device HTTP
 * settings
 */
export function withDeviceProfileHttpSettings(
  catalog: ToolCatalogSettings | undefined,
  profileId: string,
  device: HttpSettings | undefined
): ToolCatalogSettings {
  const tools = catalog ?? { sources: {} }
  const profiles = { ...tools.httpLocal?.profiles }
  if (device && !isEmptyHttpSettings(device)) profiles[profileId] = device
  else delete profiles[profileId]
  return { ...tools, httpLocal: { ...tools.httpLocal, profiles } }
}
