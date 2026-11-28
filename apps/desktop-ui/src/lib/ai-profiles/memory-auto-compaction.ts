import type { ProfileMemoryChange, ProfileMemoryTopic } from '@tyco/shared'

import {
  countMemoryCharacters,
  memoryLimitCharacters,
  needsMemoryCompaction,
} from '../chat/chat-profile-memory'
import type { invokeDesktop } from '../desktop/invoke'
import type { LlmPrompt } from '../llm/llm-prompt'
import { compactMemoryContent } from './memory-compaction'

/**
 * A file compaction could not bring under the threshold is tried again only
 * once it grew by this share of its limit: a dense file must not cost a model
 * request after every answer
 */
export const MEMORY_COMPACTION_RETRY_GROWTH_SHARE = 0.1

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
 * Compacts the memory files that grew past their compaction threshold, once the
 * answer is done. It runs in the background and tells nobody: a file that could
 * not be compacted is tried again once it grew noticeably.
 */
export function createMemoryAutoCompaction(
  deps: MemoryAutoCompactionDependencies
) {
  /** Files to compact, as `profileId\nfile` */
  const pending = new Set<string>()
  /**
   * The length a file was left at by its last compaction that stayed over the
   * threshold
   */
  const settledAt = new Map<string, number>()
  let running: Promise<void> | null = null
  let isDisposed = false

  const keyOf = (profileId: string, file: string) => `${profileId}\n${file}`

  function consider(profileId: string, file: string, characters: number) {
    if (isDisposed || !needsMemoryCompaction(file, characters)) return
    const key = keyOf(profileId, file)
    const settled = settledAt.get(key)
    const growth =
      memoryLimitCharacters(file) * MEMORY_COMPACTION_RETRY_GROWTH_SHARE
    if (settled !== undefined && characters < settled + growth) return
    pending.add(key)
  }

  /** Hears a change the model made */
  function noteChange(profileId: string, change: ProfileMemoryChange) {
    consider(profileId, change.file, countMemoryCharacters(change.after))
  }

  /**
   * Hears the files of a profile as listed: one over the threshold is compacted
   * even when no change can be made to it any more
   */
  function noteTopics(
    profileId: string,
    topics: readonly ProfileMemoryTopic[]
  ) {
    for (const topic of topics)
      consider(profileId, topic.file, topic.characters)
  }

  async function compactFile(profileId: string, file: string) {
    const key = keyOf(profileId, file)
    const content = await deps.read(profileId, file)
    const length = countMemoryCharacters(content)
    if (!needsMemoryCompaction(file, length)) {
      settledAt.delete(key)
      return
    }
    // whatever comes of it, the file is not tried again before it grows
    settledAt.set(key, length)
    const result = await deps.compact(file, content)
    if (isDisposed) return
    const resultLength = countMemoryCharacters(result)
    if (!result.trim() || resultLength >= length) {
      deps.warn(`Compaction did not shorten the memory file ${file}`)
      return
    }
    await deps.store(profileId, file, result, content)
    if (needsMemoryCompaction(file, resultLength))
      settledAt.set(key, resultLength)
    else settledAt.delete(key)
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
  async function flush(): Promise<void> {
    while (!isDisposed && (pending.size || running)) {
      running ??= drain().finally(() => {
        running = null
      })
      await running
    }
  }

  function dispose() {
    isDisposed = true
    pending.clear()
  }

  return { noteChange, noteTopics, flush, dispose }
}

export interface DesktopMemoryAutoCompactionDependencies {
  invoke: typeof invokeDesktop
  /** Runs a prompt of the app on a model; the chat's own one */
  runModel: (prompt: LlmPrompt) => Promise<string>
  warn: (message: string) => void
}

/** The compaction of a chat, over the desktop commands of memory */
export function createDesktopMemoryAutoCompaction(
  deps: DesktopMemoryAutoCompactionDependencies
) {
  return createMemoryAutoCompaction({
    read: (profileId, file) =>
      deps.invoke('peek_ai_profile_memory', { profileId, file }),
    compact: (file, content) =>
      compactMemoryContent({ file, content, runModel: deps.runModel }),
    store: (profileId, file, content, expectedContent) =>
      deps.invoke('save_compacted_ai_profile_memory', {
        profileId,
        file,
        content,
        expectedContent,
      }),
    warn: deps.warn,
  })
}
