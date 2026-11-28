import type { ProjectAccessMode, ProjectPermission } from '@tyco/shared'

import { stricterAccess } from '../chat-tools/chat-tool-policy'

/** A level the settings offer for a project a profile is connected to */
export type SelectableProjectAccessLevel =
  | 'read'
  | 'readWrite'
  | 'write'
  | 'full'

/**
 * How far a profile may go in a project it is connected to; `custom` for
 * permissions edited by hand that match no level, kept as they are
 */
export type ProjectAccessLevel = SelectableProjectAccessLevel | 'custom'

export const PROJECT_ACCESS_LEVELS: readonly SelectableProjectAccessLevel[] = [
  'read',
  'readWrite',
  'write',
  'full',
]

export const PROJECT_ACCESS_LABEL_KEYS: Record<ProjectAccessLevel, string> = {
  read: 'settings.accessLevelRead',
  readWrite: 'settings.accessLevelReadWrite',
  write: 'settings.accessLevelWrite',
  full: 'settings.accessLevelFull',
  custom: 'settings.accessLevelCustom',
}

/**
 * The level a profile has in every project of its workspace until the user
 * changes it: reading without asking, changes with confirmation
 */
export const DEFAULT_PROJECT_ACCESS_LEVEL: SelectableProjectAccessLevel =
  'readWrite'

const PERMISSIONS: Record<SelectableProjectAccessLevel, ProjectPermission> = {
  read: { read: 'allow', write: 'deny', delete: 'deny' },
  readWrite: { read: 'allow', write: 'ask', delete: 'ask' },
  write: { read: 'allow', write: 'allow', delete: 'ask' },
  full: { read: 'allow', write: 'allow', delete: 'allow' },
}

/** The permissions of a level */
export const projectPermissionFor = (
  level: SelectableProjectAccessLevel
): ProjectPermission => ({ ...PERMISSIONS[level] })

/** What a profile stores for a project it has no access to */
export const NO_PROJECT_ACCESS: ProjectPermission = {
  read: 'deny',
  write: 'deny',
  delete: 'deny',
}

/**
 * The permission a profile has in a project: the stored one, or the default
 * level when the profile stores none
 */
export function effectiveProjectPermission(
  permissions: Readonly<Record<string, ProjectPermission>> | undefined,
  projectId: string
): ProjectPermission {
  return (
    permissions?.[projectId] ??
    projectPermissionFor(DEFAULT_PROJECT_ACCESS_LEVEL)
  )
}

/** The level a profile has in a project; undefined when it has no access */
export const effectiveProjectAccessLevel = (
  permissions: Readonly<Record<string, ProjectPermission>> | undefined,
  projectId: string
): ProjectAccessLevel | undefined =>
  projectAccessLevelOf(effectiveProjectPermission(permissions, projectId))

/** The permissions with deleting no freer than writing, as Rust applies them */
export function normalizedProjectPermission(
  permission: ProjectPermission
): ProjectPermission {
  return {
    ...permission,
    delete: stricterAccess(permission.write, permission.delete),
  }
}

/**
 * The level of a stored permission; `undefined` when the profile is not
 * connected to the project, `custom` when it matches no level: shown as such,
 * never as a level that would let do more or less than it does
 */
export function projectAccessLevelOf(
  permission: ProjectPermission | undefined
): ProjectAccessLevel | undefined {
  if (!permission) return undefined
  if (permission.read === 'deny' && permission.write === 'deny')
    return undefined
  const level = PROJECT_ACCESS_LEVELS.find((candidate) => {
    const preset = PERMISSIONS[candidate]
    return (
      preset.read === permission.read &&
      preset.write === permission.write &&
      preset.delete === permission.delete
    )
  })
  return level ?? 'custom'
}

/**
 * The permissions with one project at `level`, or without access to it. The
 * default level is stored as no entry, so it follows the default
 */
export function withProjectAccess(
  permissions: Readonly<Record<string, ProjectPermission>>,
  projectId: string,
  level: ProjectAccessLevel | undefined
): Record<string, ProjectPermission> {
  // a custom permission stays as it is
  if (level === 'custom') return { ...permissions }
  const { [projectId]: _removed, ...rest } = permissions
  if (!level) return { ...rest, [projectId]: { ...NO_PROJECT_ACCESS } }
  const permission = projectPermissionFor(level)
  return level === DEFAULT_PROJECT_ACCESS_LEVEL
    ? rest
    : { ...rest, [projectId]: permission }
}

const raise = (mode: ProjectAccessMode, isRaised: boolean) =>
  isRaised ? 'allow' : mode

/**
 * The permission with the operations "always allowed" from a call: what it
 * names becomes `allow`, deleting staying no freer than writing
 */
export function withAlwaysAllowedOperations(
  permission: ProjectPermission,
  operations: readonly ('read' | 'write' | 'delete')[]
): ProjectPermission {
  return normalizedProjectPermission({
    read: raise(permission.read, operations.includes('read')),
    write: raise(permission.write, operations.includes('write')),
    delete: raise(permission.delete, operations.includes('delete')),
  })
}
