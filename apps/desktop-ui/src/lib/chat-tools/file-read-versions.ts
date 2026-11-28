/**
 * The versions of the files each conversation has read or written, which a
 * write or an edit names: Rust refuses to change a file the conversation has
 * not read, or that changed since it did. Kept in memory only: after a restart
 * the model reads a file again before changing it
 */

/** Conversations whose versions are kept; the least recently used go first */
export const MAX_TRACKED_CONVERSATIONS = 50
/** Files kept per conversation; the least recently used go first */
export const MAX_TRACKED_FILES = 500

/** A model path in the one form Rust gives back: `workspace/a/b.md` */
export function normalizeFilePath(path: string): string {
  return path
    .split(/[\\/]/)
    .filter((part) => part && part !== '.')
    .join('/')
}

export interface FileReadVersions {
  /** The version the conversation last read or wrote of the file */
  get(conversationId: string, path: string): string | undefined
  /** Notes a version under each of the paths that name the file */
  note(conversationId: string, paths: readonly string[], version: string): void
  /** Forgets a file, or every file of a folder, moved or deleted */
  forget(conversationId: string, path: string): void
}

export function createFileReadVersions(): FileReadVersions {
  const conversations = new Map<string, Map<string, string>>()

  /** The versions of a conversation, made the most recently used */
  function versionsOf(conversationId: string, create: boolean) {
    let versions = conversations.get(conversationId)
    if (versions) conversations.delete(conversationId)
    else if (create) versions = new Map()
    if (!versions) return undefined
    conversations.set(conversationId, versions)
    while (conversations.size > MAX_TRACKED_CONVERSATIONS)
      conversations.delete(conversations.keys().next().value!)
    return versions
  }

  return {
    get(conversationId, path) {
      return versionsOf(conversationId, false)?.get(normalizeFilePath(path))
    },
    note(conversationId, paths, version) {
      const versions = versionsOf(conversationId, true)!
      for (const path of new Set(paths.map(normalizeFilePath))) {
        if (!path) continue
        versions.delete(path)
        versions.set(path, version)
      }
      while (versions.size > MAX_TRACKED_FILES)
        versions.delete(versions.keys().next().value!)
    },
    forget(conversationId, path) {
      const versions = versionsOf(conversationId, false)
      const target = normalizeFilePath(path)
      if (!versions || !target) return
      for (const key of [...versions.keys()])
        if (key === target || key.startsWith(`${target}/`)) versions.delete(key)
    },
  }
}
