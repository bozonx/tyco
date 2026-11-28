import { describe, expect, it, vi } from 'vitest'

import {
  createDesktopMemoryAutoCompaction,
  createMemoryAutoCompaction,
} from './memory-auto-compaction'

const long = (characters: number) => `# Core\n${'x'.repeat(characters)}\n`

function setup(files: Record<string, string>, compacted = '# Core\n- short\n') {
  const deps = {
    read: vi.fn(async (_profileId: string, file: string) => files[file]),
    compact: vi.fn(async () => compacted),
    store: vi.fn(async () => undefined),
    warn: vi.fn(),
  }
  return { deps, compaction: createMemoryAutoCompaction(deps) }
}

describe('createMemoryAutoCompaction', () => {
  it('compacts a file the chat grew past the threshold, over the text it read', async () => {
    const core = long(4500)
    const { deps, compaction } = setup({ 'core.md': core })
    compaction.noteChange('doc', { file: 'core.md', after: core })
    await compaction.flush()
    expect(deps.compact).toHaveBeenCalledWith('core.md', core)
    expect(deps.store).toHaveBeenCalledWith(
      'doc',
      'core.md',
      '# Core\n- short\n',
      core
    )
    // nothing is left to do
    await compaction.flush()
    expect(deps.compact).toHaveBeenCalledTimes(1)
  })

  it('leaves files under the threshold alone', async () => {
    const { deps, compaction } = setup({ 'health.md': long(9000) })
    compaction.noteChange('doc', { file: 'health.md', after: long(9000) })
    await compaction.flush()
    expect(deps.read).not.toHaveBeenCalled()
  })

  it('stores nothing that is not shorter, and tells only the log', async () => {
    const core = long(4500)
    const { deps, compaction } = setup({ 'core.md': core }, core)
    compaction.noteChange('doc', { file: 'core.md', after: core })
    await compaction.flush()
    expect(deps.store).not.toHaveBeenCalled()
    expect(deps.warn).toHaveBeenCalled()
  })

  it('keeps going after a failed file', async () => {
    const core = long(4500)
    const topic = long(13_000)
    const { deps, compaction } = setup({ 'core.md': core, 'notes.md': topic })
    deps.compact.mockRejectedValueOnce(new Error('offline'))
    compaction.noteChange('doc', { file: 'core.md', after: core })
    compaction.noteChange('doc', { file: 'notes.md', after: topic })
    await compaction.flush()
    expect(deps.warn).toHaveBeenCalledWith(expect.stringContaining('offline'))
    expect(deps.store).toHaveBeenCalledWith(
      'doc',
      'notes.md',
      expect.any(String),
      topic
    )
  })

  it('does nothing once disposed', async () => {
    const core = long(4500)
    const { deps, compaction } = setup({ 'core.md': core })
    compaction.noteChange('doc', { file: 'core.md', after: core })
    compaction.dispose()
    await compaction.flush()
    expect(deps.read).not.toHaveBeenCalled()
  })

  it('tries a file it could not bring under the threshold only once it grew', async () => {
    const core = long(4500)
    const stillLong = long(4200)
    const { deps, compaction } = setup({ 'core.md': core }, stillLong)
    compaction.noteChange('doc', { file: 'core.md', after: core })
    await compaction.flush()
    expect(deps.store).toHaveBeenCalledTimes(1)
    // a small growth after it costs no request
    compaction.noteChange('doc', { file: 'core.md', after: long(4300) })
    await compaction.flush()
    expect(deps.compact).toHaveBeenCalledTimes(1)
    // a growth by a tenth of the limit is tried again
    compaction.noteChange('doc', { file: 'core.md', after: long(4800) })
    await compaction.flush()
    expect(deps.compact).toHaveBeenCalledTimes(2)
  })

  it('does not retry after every answer while offline', async () => {
    const core = long(4500)
    const { deps, compaction } = setup({ 'core.md': core })
    deps.compact.mockRejectedValue(new Error('offline'))
    for (let turn = 0; turn < 3; turn += 1) {
      compaction.noteChange('doc', { file: 'core.md', after: core })
      await compaction.flush()
    }
    expect(deps.compact).toHaveBeenCalledTimes(1)
  })

  it('compacts a listed file over the threshold that no write can reach', async () => {
    const core = long(5200)
    const { deps, compaction } = setup({ 'core.md': core })
    compaction.noteTopics('doc', [
      {
        file: 'core.md',
        title: 'Core',
        bytes: 5210,
        characters: 5210,
        updatedAt: 1,
      },
      {
        file: 'notes.md',
        title: 'Notes',
        bytes: 100,
        characters: 100,
        updatedAt: 1,
      },
    ])
    await compaction.flush()
    expect(deps.read).toHaveBeenCalledTimes(1)
    expect(deps.store).toHaveBeenCalledWith(
      'doc',
      'core.md',
      expect.any(String),
      core
    )
  })
})

describe('createDesktopMemoryAutoCompaction', () => {
  it('reads and stores through the memory commands', async () => {
    const core = long(4500)
    const invoke = vi.fn(async (command: string) =>
      command === 'peek_ai_profile_memory' ? core : undefined
    )
    const compaction = createDesktopMemoryAutoCompaction({
      invoke: invoke as never,
      runModel: async () => '# Core\n- short\n',
      warn: vi.fn(),
    })
    compaction.noteChange('doc', { file: 'core.md', after: core })
    await compaction.flush()
    expect(invoke).toHaveBeenCalledWith('peek_ai_profile_memory', {
      profileId: 'doc',
      file: 'core.md',
    })
    expect(invoke).toHaveBeenCalledWith('save_compacted_ai_profile_memory', {
      profileId: 'doc',
      file: 'core.md',
      content: '# Core\n- short',
      expectedContent: core,
    })
  })
})
