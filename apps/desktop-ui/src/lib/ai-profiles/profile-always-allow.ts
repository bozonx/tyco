import type { AiProfile, ToolCatalogSettings } from '@tyco/shared'

import type { ChatToolAlwaysAllowTarget } from '../chat-tools/chat-tool-registry'
import { isDeviceLocalRule, withHttpRule } from '../chat-tools/http-access'
import { withToolState } from '../chat-tools/tool-catalog'

/** What "always allow" may change in a profile */
export type AlwaysAllowProfilePatch = Partial<
  Pick<AiProfile, 'tools' | 'projectPermissions' | 'http'>
>
import {
  effectiveProjectPermission,
  projectAccessLevelOf,
  withAlwaysAllowedOperations,
} from './project-access'

/**
 * What "always allow" of a call changes in the profile: the tool's policy
 * becomes `allow`, or the project's permission for the operations of a file
 * call. Only this profile changes; undefined when there is nothing to change,
 * e.g. a project the profile is no longer connected to
 */
export function alwaysAllowedProfilePatch(
  profile: Pick<AiProfile, 'tools' | 'projectPermissions' | 'http'>,
  target: ChatToolAlwaysAllowTarget
): AlwaysAllowProfilePatch | undefined {
  if (target.kind === 'httpRule') {
    // a rule of this computer or the local network stays on the device
    if (isDeviceLocalRule({ ...target, methods: [...target.methods] }))
      return undefined
    return {
      http: withHttpRule(profile.http, {
        origin: target.origin,
        methods: [...target.methods],
        addressClass: target.addressClass,
      }),
    }
  }
  if (target.kind === 'tool')
    return {
      tools: withToolState(
        profile.tools,
        // the annotations only matter for the default, which `allow` is
        // compared to: unknown ones are not read-only, so `allow` is kept
        { source: target.source, name: target.toolName, annotations: {} },
        'allow'
      ),
    }
  const current = effectiveProjectPermission(
    profile.projectPermissions,
    target.projectId
  )
  if (!projectAccessLevelOf(current)) return undefined
  return {
    projectPermissions: {
      ...profile.projectPermissions,
      [target.projectId]: withAlwaysAllowedOperations(
        current,
        target.operations
      ),
    },
  }
}

/**
 * What "always allow" of a call changes in the profile, all its targets at
 * once; undefined when none of them changes anything
 */
export function alwaysAllowedProfilePatchOf(
  profile: Pick<AiProfile, 'tools' | 'projectPermissions' | 'http'>,
  targets: readonly ChatToolAlwaysAllowTarget[]
): AlwaysAllowProfilePatch | undefined {
  let current = profile
  let patch: AlwaysAllowProfilePatch = {}
  for (const target of targets) {
    const next = alwaysAllowedProfilePatch(current, target)
    if (!next) continue
    patch = { ...patch, ...next }
    current = { ...current, ...next }
  }
  return Object.keys(patch).length ? patch : undefined
}

/**
 * What "always allow" changes on this device for a profile: the rules of
 * `http_request` for this computer and the local network. Undefined when there
 * is nothing to change
 */
export function alwaysAllowedDeviceToolsOf(
  catalog: ToolCatalogSettings | undefined,
  profileId: string,
  targets: readonly ChatToolAlwaysAllowTarget[]
): ToolCatalogSettings | undefined {
  const rules = targets.flatMap((target) =>
    target.kind === 'httpRule' &&
    isDeviceLocalRule({ ...target, methods: [...target.methods] })
      ? [target]
      : []
  )
  if (!rules.length) return undefined
  const profiles = catalog?.httpLocal?.profiles ?? {}
  const settings = rules.reduce(
    (current, rule) =>
      withHttpRule(current, {
        origin: rule.origin,
        methods: [...rule.methods],
        addressClass: rule.addressClass,
      }),
    profiles[profileId]
  )
  return {
    sources: {},
    ...catalog,
    httpLocal: {
      ...catalog?.httpLocal,
      profiles: { ...profiles, [profileId]: settings },
    },
  }
}
