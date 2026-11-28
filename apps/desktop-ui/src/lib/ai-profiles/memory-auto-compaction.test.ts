import { describe, expect, it, vi } from 'vitest'

import { createMemoryAutoCompaction } from './memory-auto-compaction'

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
})
