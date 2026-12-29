import type { AiProfile, ToolCatalogSettings } from '@tyco/shared'

import type { ChatToolAlwaysAllowTarget } from '../chat-tools/chat-tool-registry'
import { withToolState } from '../chat-tools/tool-catalog'
import {
  deviceProfileHttpSettings,
  effectiveProfileFilesAccess,
  isDeviceHttpApproval,
  raisedProfileFilesAccess,
  withAddedProfileHttpApproval,
  withAddedProfileLeakTarget,
  withDeviceProfileHttpSettings,
} from './profile-chat-approvals'
import {
  effectiveProjectPermission,
  withAlwaysAllowedOperations,
} from './project-access'

/** What "always allow" may change in a profile */
export type AlwaysAllowProfilePatch = Partial<
  Pick<
    AiProfile,
    'tools' | 'projectPermissions' | 'profileFilesAccess' | 'chatApprovals'
  >
>

type ProfileForAlwaysAllow = Pick<
  AiProfile,
  'tools' | 'projectPermissions' | 'profileFilesAccess' | 'chatApprovals'
>

/**
 * What "always allow" of a call changes in the profile: the tool's policy
 * becomes `allow`, the project's permission rises, `workspace/` access rises,
 * or a public HTTP origin / leak target is added to `chatApprovals`. Device-
 * local HTTP origins (`private`/`loopback`) are handled by
 * `alwaysAllowedDeviceToolsPatchOf`.
 */
export function alwaysAllowedProfilePatch(
  profile: ProfileForAlwaysAllow,
  target: ChatToolAlwaysAllowTarget
): AlwaysAllowProfilePatch | undefined {
  switch (target.kind) {
    case 'tool':
      return {
        tools: withToolState(
          profile.tools,
          // the annotations only matter for the default, which `allow` is
          // compared to: unknown ones are not read-only, so `allow` is kept
          {
            source: target.source,
            name: target.toolName,
            annotations: {},
            recipientRevision: target.recipientRevision,
          },
          'allow'
        ),
      }
    case 'project': {
      const current = effectiveProjectPermission(
        profile.projectPermissions,
        target.projectId
      )
      if (!current) return undefined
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
    case 'profileFiles': {
      const current = effectiveProfileFilesAccess(profile.profileFilesAccess)
      const next = raisedProfileFilesAccess(current, target.access)
      if (next === current) return undefined
      return { profileFilesAccess: next }
    }
    case 'httpOrigin': {
      if (isDeviceHttpApproval(target.approval)) return undefined
      const { shared } = withAddedProfileHttpApproval(
        profile.chatApprovals,
        undefined,
        target.approval
      )
      return shared ? { chatApprovals: shared } : undefined
    }
    case 'leakTarget': {
      const next = withAddedProfileLeakTarget(
        profile.chatApprovals,
        target.target
      )
      return { chatApprovals: next }
    }
  }
}

/**
 * What "always allow" of a call changes in the profile, all its targets at
 * once; undefined when none of them changes anything
 */
export function alwaysAllowedProfilePatchOf(
  profile: ProfileForAlwaysAllow,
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
 * What "always allow" of a call changes in the device-local `UserConfig.tools`
 * (`tools.httpLocal.profiles.<profileId>.chatApprovals`) for `private` and
 * `loopback` HTTP origins; undefined when none of the targets are
 * device-local.
 */
export function alwaysAllowedDeviceToolsPatchOf(
  catalog: ToolCatalogSettings | undefined,
  profileId: string,
  targets: readonly ChatToolAlwaysAllowTarget[]
): ToolCatalogSettings | undefined {
  let device = deviceProfileHttpSettings(catalog, profileId)
  let changed = false
  for (const target of targets) {
    if (target.kind !== 'httpOrigin' || !isDeviceHttpApproval(target.approval))
      continue
    const next = withAddedProfileHttpApproval(
      undefined,
      device,
      target.approval
    )
    device = next.device
    changed = true
  }
  return changed
    ? withDeviceProfileHttpSettings(catalog, profileId, device)
    : undefined
}
