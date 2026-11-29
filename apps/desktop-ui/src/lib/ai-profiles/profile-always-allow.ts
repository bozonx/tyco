import type { AiProfile } from '@tyco/shared'

import type { ChatToolAlwaysAllowTarget } from '../chat-tools/chat-tool-registry'
import { withToolState } from '../chat-tools/tool-catalog'

/** What "always allow" may change in a profile */
export type AlwaysAllowProfilePatch = Partial<
  Pick<AiProfile, 'tools' | 'projectPermissions'>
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
  profile: Pick<AiProfile, 'tools' | 'projectPermissions'>,
  target: ChatToolAlwaysAllowTarget
): AlwaysAllowProfilePatch | undefined {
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
  profile: Pick<AiProfile, 'tools' | 'projectPermissions'>,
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
