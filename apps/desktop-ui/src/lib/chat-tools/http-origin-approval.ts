import type {
  AddressClass,
  HttpOriginAccess,
  HttpOriginApproval,
} from '@tyco/shared'

/** What an HTTP request needs from an origin approval rule */
export interface HttpApprovalRequirement {
  origin: string
  addressClass: AddressClass
  access: HttpOriginAccess
  /** Secret variable IDs (not names) referenced in request headers */
  secretVariableIds: readonly string[]
}

/** Whether `granted` method access covers `required` (`write` covers `read`) */
export function httpOriginAccessCovers(
  granted: HttpOriginAccess | undefined,
  required: HttpOriginAccess
): boolean {
  if (!granted) return false
  return granted === 'write' || granted === required
}

/** Whether `approval` binds every secret variable ID in `secretVariableIds` */
export function httpApprovalCoversSecrets(
  approval: HttpOriginApproval | undefined,
  secretVariableIds: readonly string[]
): boolean {
  if (secretVariableIds.length === 0) return true
  const granted = approval?.secretVariableIds
  if (!granted?.length) return false
  return secretVariableIds.every((id) => granted.includes(id))
}

/** Finds the approval rule for `origin` (and `addressClass`, when given) */
export function findHttpOriginApproval(
  approvals: readonly HttpOriginApproval[],
  origin: string,
  addressClass?: AddressClass
): HttpOriginApproval | undefined {
  return approvals.find(
    (item) =>
      item.origin === origin &&
      (addressClass === undefined || item.addressClass === addressClass)
  )
}

/**
 * Whether `requirement` is covered by the network row (`isNetworkRowAllowed`)
 * and `approvals`:
 *
 * - Access is covered if `isNetworkRowAllowed` or `rule.access` covers it;
 * - Secrets are covered only if every secret variable ID is bound in `rule`.
 */
export function isHttpRequestCoveredByApproval(
  approvals: readonly HttpOriginApproval[],
  requirement: HttpApprovalRequirement,
  isNetworkRowAllowed: boolean
): boolean {
  const rule = findHttpOriginApproval(
    approvals,
    requirement.origin,
    requirement.addressClass
  )
  const accessCovered =
    isNetworkRowAllowed ||
    httpOriginAccessCovers(rule?.access, requirement.access)
  if (!accessCovered) return false
  return httpApprovalCoversSecrets(rule, requirement.secretVariableIds)
}

/**
 * Whether `requirement` has an explicit approval rule for its `(origin,
 * addressClass)` that covers the request. Used to skip
 * `asksAfterUntrustedContent` when the user explicitly approved this origin
 * rather than relying solely on a broad network row `allow`.
 */
export function isHttpRequestExplicitlyApproved(
  approvals: readonly HttpOriginApproval[],
  requirement: HttpApprovalRequirement,
  isNetworkRowAllowed: boolean
): boolean {
  const rule = findHttpOriginApproval(
    approvals,
    requirement.origin,
    requirement.addressClass
  )
  if (!rule) return false
  return isHttpRequestCoveredByApproval(
    [rule],
    requirement,
    isNetworkRowAllowed
  )
}

function normalizeApproval(approval: HttpOriginApproval): HttpOriginApproval {
  const secretVariableIds = approval.secretVariableIds?.length
    ? [...new Set(approval.secretVariableIds)]
    : undefined
  return {
    origin: approval.origin,
    addressClass: approval.addressClass,
    ...(approval.access ? { access: approval.access } : {}),
    ...(secretVariableIds ? { secretVariableIds } : {}),
  }
}

/** Merges `next` into `approvals` for the same `(origin, addressClass)` */
export function mergeHttpOriginApproval(
  approvals: readonly HttpOriginApproval[],
  next: HttpOriginApproval
): HttpOriginApproval[] {
  const normalized = normalizeApproval(next)
  const index = approvals.findIndex(
    (item) =>
      item.origin === normalized.origin &&
      item.addressClass === normalized.addressClass
  )
  if (index === -1) return [...approvals, normalized]
  const current = approvals[index]!
  const access: HttpOriginAccess | undefined =
    current.access === 'write' || normalized.access === 'write'
      ? 'write'
      : current.access === 'read' || normalized.access === 'read'
        ? 'read'
        : undefined
  const secretVariableIds = [
    ...new Set([
      ...(current.secretVariableIds ?? []),
      ...(normalized.secretVariableIds ?? []),
    ]),
  ]
  const merged: HttpOriginApproval = {
    origin: current.origin,
    addressClass: current.addressClass,
    ...(access ? { access } : {}),
    ...(secretVariableIds.length ? { secretVariableIds } : {}),
  }
  return approvals.map((item, at) => (at === index ? merged : item))
}

/** Removes approvals matching `origin` (and `addressClass`, when given) */
export function removeHttpOriginApproval(
  approvals: readonly HttpOriginApproval[],
  origin: string,
  addressClass?: AddressClass
): HttpOriginApproval[] {
  return approvals.filter(
    (item) =>
      item.origin !== origin ||
      (addressClass !== undefined && item.addressClass !== addressClass)
  )
}

const ORIGIN_LEAK_PREFIX = 'origin:'

/**
 * Whether any approval rule for `origin` covers `leakTarget`
 * (`origin:<origin>`)
 */
export function httpApprovalCoversLeakTarget(
  approvals: readonly HttpOriginApproval[],
  leakTarget: string
): boolean {
  if (!leakTarget.startsWith(ORIGIN_LEAK_PREFIX)) return false
  const origin = leakTarget.slice(ORIGIN_LEAK_PREFIX.length)
  return approvals.some((item) => item.origin === origin)
}
