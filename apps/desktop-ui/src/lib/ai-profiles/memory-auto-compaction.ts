import type { ProfileMemoryChange } from '@tyco/shared'

import {
  countMemoryCharacters,
  needsMemoryCompaction,
} from '../chat/chat-profile-memory'

export interface MemoryAutoCompactionDependencies {
  /** Reads a memory file as it is now, not as a read of the model */
  read: (profileId: string, file: string) => Promise<string>
  /** The compacted text of a file */
  compact: (file: string, content: string) => Promise<string>
  /** Stores the compacted text, only while the file is still `expectedContent` */
  store: (
    profileId: string,
    file: string,
    content: string,
    expectedContent: string
  ) => Promise<unknown>
  warn: (message: string) => void
}

/**
 * Compacts the memory files a chat grew past their compaction threshold, once
 * its answer is done. It runs in the background and tells nobody: a file that
 * could not be compacted is tried again after its next change.
 */
export function createMemoryAutoCompaction(
  deps: MemoryAutoCompactionDependencies
) {
  /** Files to compact, as `profileId\nfile` */
  const pending = new Set<string>()
  let running: Promise<void> | null = null
  let isDisposed = false

  function noteChange(profileId: string, change: ProfileMemoryChange) {
    if (isDisposed) return
    if (needsMemoryCompaction(change.file, countMemoryCharacters(change.after)))
      pending.add(`${profileId}\n${change.file}`)
  }

  async function compactFile(profileId: string, file: string) {
    const content = await deps.read(profileId, file)
    if (!needsMemoryCompaction(file, countMemoryCharacters(content))) return
    const result = await deps.compact(file, content)
    if (isDisposed) return
    if (
      !result.trim() ||
      countMemoryCharacters(result) >= countMemoryCharacters(content)
    ) {
      deps.warn(`Compaction did not shorten the memory file ${file}`)
      return
    }
    await deps.store(profileId, file, result, content)
  }

  async function drain() {
    while (pending.size && !isDisposed) {
      const [key] = pending
      pending.delete(key)
      const [profileId, file] = key.split('\n')
      try {
        await compactFile(profileId, file)
      } catch (error) {
        deps.warn(`Could not compact the memory file ${file}: ${String(error)}`)
      }
    }
  }

  /** Compacts what is pending; resolves when nothing is left */
  function flush(): Promise<void> {
    if (isDisposed || (!pending.size && !running)) return Promise.resolve()
    running ??= drain().finally(() => {
      running = null
    })
    return running
  }

  function dispose() {
    isDisposed = true
    pending.clear()
  }

  return { noteChange, flush, dispose }
}
