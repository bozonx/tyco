import { toolContext } from '../../test/chat-tool-context'
import { describe, expect, it, vi } from 'vitest'

import { createChatToolPolicy } from './chat-tool-policy'
import { createChatToolRegistry } from './chat-tool-registry'
import {
  createMemoryToolProvider,
  MEMORY_INSTRUCTIONS_FULL,
  MEMORY_INSTRUCTIONS_READ_ONLY,
  type MemoryToolsDependencies,
} from './memory-tools'
import { MEMORY_SOURCE } from './tool-catalog'

function createFakeMemoryDeps(
  overrides?: Partial<MemoryToolsDependencies>
): MemoryToolsDependencies {
  const deps: MemoryToolsDependencies = {
    // a preview reads as the model does, without counting as its read
    peekMemory: (profileId, file) => deps.readMemory(profileId, file),
    readMemory: vi.fn(async (_profileId: string, file: string) => {
      if (file === 'core.md') return '# Core\n- Fact 1'
      if (file === 'health.md') return '# Health\n- Allergy to dust'
      return ''
    }),
    searchMemory: vi.fn(async () => [
      { file: 'health.md', lineNumber: 2, text: '- Allergy to dust' },
    ]),
    addFact: vi.fn(async (_profileId, file, _fact) => ({
      file,
      after: 'updated',
    })),
    replaceMemory: vi.fn(async (_profileId, file, _old, _new) => ({
      file,
      after: 'updated',
    })),
    rewriteMemory: vi.fn(async (_profileId, file, _content) => ({
      file,
      after: 'rewritten',
    })),
    getMemoryMode: vi.fn(() => 'auto' as const),
    getChatId: vi.fn(() => 'chat-123'),
    ...overrides,
  }
  return deps
}

describe('memory-tools', () => {
  it('registers all 5 tools in auto mode with allow access', async () => {
    const deps = createFakeMemoryDeps()
    const provider = createMemoryToolProvider(deps)
    const tools = await provider.tools({
      ...toolContext('prof-1'),
      modelId: 'gpt-4',
      memoryMode: 'auto',
    })

    expect(tools.map((t) => t.name)).toEqual([
      'memory_read',
      'memory_search',
      'memory_add',
      'memory_replace',
      'memory_rewrite',
    ])

    for (const tool of tools) {
      expect(tool.source).toEqual(MEMORY_SOURCE)
      expect(tool.defaultPolicy).toBe('allow')
      expect(tool.readsPersonalData).toBe(true)
    }

    expect(
      provider.instructions?.({
        ...toolContext('prof-1'),
        modelId: 'gpt-4',
        memoryMode: 'auto',
      })
    ).toBe(MEMORY_INSTRUCTIONS_FULL)
  })

  it('only registers read tools in read-only mode and provides read-only instructions', async () => {
    const deps = createFakeMemoryDeps()
    const provider = createMemoryToolProvider(deps)
    const tools = await provider.tools({
      ...toolContext('prof-1'),
      modelId: 'gpt-4',
      memoryMode: 'read-only',
    })

    expect(tools.map((t) => t.name)).toEqual(['memory_read', 'memory_search'])
    expect(
      provider.instructions?.({
        ...toolContext('prof-1'),
        modelId: 'gpt-4',
        memoryMode: 'read-only',
      })
    ).toBe(MEMORY_INSTRUCTIONS_READ_ONLY)
  })

  it('returns no tools and no instructions in off mode or when profileId is null', async () => {
    const deps = createFakeMemoryDeps()
    const provider = createMemoryToolProvider(deps)

    expect(
      await provider.tools({
        ...toolContext('prof-1'),
        modelId: 'gpt-4',
        memoryMode: 'off',
      })
    ).toEqual([])
    expect(
      provider.instructions?.({
        ...toolContext('prof-1'),
        modelId: 'gpt-4',
        memoryMode: 'off',
      })
    ).toBeUndefined()

    expect(
      await provider.tools({ ...toolContext(null), modelId: 'gpt-4' })
    ).toEqual([])
    expect(
      provider.instructions?.({ ...toolContext(null), modelId: 'gpt-4' })
    ).toBeUndefined()
  })

  describe('tool execution', () => {
    it('executes memory_read', async () => {
      const deps = createFakeMemoryDeps()
      const provider = createMemoryToolProvider(deps)
      const tools = await provider.tools({
        ...toolContext('prof-1'),
        modelId: 'gpt-4',
        memoryMode: 'auto',
      })
      const readTool = tools.find((t) => t.name === 'memory_read')!

      const result = await readTool.execute(
        { file: 'core.md' },
        {
          signal: new AbortController().signal,
          toolCallId: 'call-1',
          outputLimitCharacters: 1000,
        }
      )
      expect(deps.readMemory).toHaveBeenCalledWith(
        'prof-1',
        'core.md',
        'chat-123'
      )
      expect(result).toBe('# Core\n- Fact 1')
    })

    it('executes memory_search and formats results', async () => {
      const deps = createFakeMemoryDeps()
      const provider = createMemoryToolProvider(deps)
      const tools = await provider.tools({
        ...toolContext('prof-1'),
        modelId: 'gpt-4',
        memoryMode: 'auto',
      })
      const searchTool = tools.find((t) => t.name === 'memory_search')!

      const result = await searchTool.execute(
        { query: 'dust' },
        {
          signal: new AbortController().signal,
          toolCallId: 'call-2',
          outputLimitCharacters: 1000,
        }
      )
      expect(deps.searchMemory).toHaveBeenCalledWith('prof-1', 'dust')
      expect(result).toBe('health.md:2: - Allergy to dust')

      // Empty search
      vi.mocked(deps.searchMemory).mockResolvedValueOnce([])
      const emptyResult = await searchTool.execute(
        { query: 'cats' },
        {
          signal: new AbortController().signal,
          toolCallId: 'call-3',
          outputLimitCharacters: 1000,
        }
      )
      expect(emptyResult).toBe('No matches found in memory.')
    })

    it('executes memory_add passing chatId and returns confirmation', async () => {
      const onChange = vi.fn()
      const deps = createFakeMemoryDeps({ onChange })
      const provider = createMemoryToolProvider(deps)
      const tools = await provider.tools({
        ...toolContext('prof-1'),
        modelId: 'gpt-4',
        memoryMode: 'auto',
      })
      const addTool = tools.find((t) => t.name === 'memory_add')!

      const result = await addTool.execute(
        { file: 'health.md', fact: 'Lactose intolerance' },
        {
          signal: new AbortController().signal,
          toolCallId: 'call-4',
          outputLimitCharacters: 1000,
        }
      )
      expect(deps.addFact).toHaveBeenCalledWith(
        'prof-1',
        'health.md',
        'Lactose intolerance',
        'chat-123',
        { section: undefined, description: undefined }
      )
      expect(result).toBe('Added fact to health.md')
      // the change is told on, so that a grown file can be compacted
      expect(onChange).toHaveBeenCalledWith('prof-1', {
        file: 'health.md',
        after: 'updated',
      })
    })

    it('forgets a fact only when told to', async () => {
      const deps = createFakeMemoryDeps()
      const provider = createMemoryToolProvider(deps)
      const tools = await provider.tools({
        ...toolContext('prof-1'),
        modelId: 'gpt-4',
        memoryMode: 'auto',
      })
      const replaceTool = tools.find((t) => t.name === 'memory_replace')!
      const result = await replaceTool.execute(
        { file: 'core.md', old: '- Lives in Kazan', new: '', forget: true },
        {
          signal: new AbortController().signal,
          toolCallId: 'call-f',
          outputLimitCharacters: 1000,
        }
      )
      expect(deps.replaceMemory).toHaveBeenCalledWith(
        'prof-1',
        'core.md',
        '- Lives in Kazan',
        '',
        'chat-123',
        true
      )
      expect(result).toBe('Forgot the text in core.md')
      // the chat keeps the call without what was forgotten
      expect(
        replaceTool.storedInput?.({ old: '- Lives in Kazan', forget: true })
      ).toEqual({ old: '', forget: true })
      const kept = { old: '- outdated', new: '' }
      expect(replaceTool.storedInput?.(kept)).toBe(kept)
      expect(MEMORY_INSTRUCTIONS_FULL).toContain('forget: true')
    })

    it('tells the model the size limits of memory files', () => {
      expect(MEMORY_INSTRUCTIONS_FULL).toContain('5,000 characters')
      expect(MEMORY_INSTRUCTIONS_FULL).toContain('16,000 for a topic')
      expect(MEMORY_INSTRUCTIONS_FULL).not.toContain('size warning')
    })

    it('shares one session approval key across all memory write tools', async () => {
      const deps = createFakeMemoryDeps()
      const provider = createMemoryToolProvider(deps)
      const tools = await provider.tools({
        ...toolContext('prof-1'),
        modelId: 'gpt-4',
        memoryMode: 'auto',
      })
      const writeTools = tools.filter((t) =>
        ['memory_add', 'memory_replace', 'memory_rewrite'].includes(t.name)
      )
      expect(writeTools).toHaveLength(3)
      for (const tool of writeTools) {
        expect(tool.approvalKey?.({ file: 'core.md' })).toBe(
          'core:memory:write'
        )
        expect(tool.approvalKey?.({ file: 'work.md' })).toBe(
          'core:memory:write'
        )
      }
    })

    it('executes memory_replace and returns replacement or removal confirmation', async () => {
      const deps = createFakeMemoryDeps()
      const provider = createMemoryToolProvider(deps)
      const tools = await provider.tools({
        ...toolContext('prof-1'),
        modelId: 'gpt-4',
        memoryMode: 'auto',
      })
      const replaceTool = tools.find((t) => t.name === 'memory_replace')!

      const replaceResult = await replaceTool.execute(
        { file: 'health.md', old: 'Allergy to dust', new: 'Mild dust allergy' },
        {
          signal: new AbortController().signal,
          toolCallId: 'call-5',
          outputLimitCharacters: 1000,
        }
      )
      expect(deps.replaceMemory).toHaveBeenCalledWith(
        'prof-1',
        'health.md',
        'Allergy to dust',
        'Mild dust allergy',
        'chat-123',
        false
      )
      expect(replaceResult).toBe('Replaced text in health.md')

      const removeResult = await replaceTool.execute(
        { file: 'health.md', old: 'Allergy to dust', new: '' },
        {
          signal: new AbortController().signal,
          toolCallId: 'call-6',
          outputLimitCharacters: 1000,
        }
      )
      expect(removeResult).toBe('Removed text from health.md')
    })

    it('executes memory_rewrite and returns confirmation', async () => {
      const deps = createFakeMemoryDeps()
      const provider = createMemoryToolProvider(deps)
      const tools = await provider.tools({
        ...toolContext('prof-1'),
        modelId: 'gpt-4',
        memoryMode: 'auto',
      })
      const rewriteTool = tools.find((t) => t.name === 'memory_rewrite')!

      const result = await rewriteTool.execute(
        { file: 'core.md', content: '# Compact Core\n- Fact' },
        {
          signal: new AbortController().signal,
          toolCallId: 'call-7',
          outputLimitCharacters: 1000,
        }
      )
      expect(deps.rewriteMemory).toHaveBeenCalledWith(
        'prof-1',
        'core.md',
        '# Compact Core\n- Fact',
        'chat-123'
      )
      expect(result).toBe('Rewrote core.md')
    })
  })

  describe('tool previews', () => {
    it('generates file diff preview for memory_add', async () => {
      const deps = createFakeMemoryDeps()
      const provider = createMemoryToolProvider(deps)
      const tools = await provider.tools({
        ...toolContext('prof-1'),
        modelId: 'gpt-4',
        memoryMode: 'auto',
      })
      const addTool = tools.find((t) => t.name === 'memory_add')!

      const preview = await addTool.preview!(
        { file: 'health.md', fact: 'Lactose intolerance' },
        new AbortController().signal
      )
      expect(preview).toEqual({
        kind: 'file-change',
        path: 'memory/health.md',
        before: '# Health\n- Allergy to dust',
        after: '# Health\n- Allergy to dust\n- Lactose intolerance\n',
      })

      // When fact already starts with a bullet dash
      const bulletPreview = await addTool.preview!(
        { file: 'health.md', fact: '- Already has dash' },
        new AbortController().signal
      )
      expect(bulletPreview).toEqual({
        kind: 'file-change',
        path: 'memory/health.md',
        before: '# Health\n- Allergy to dust',
        after: '# Health\n- Allergy to dust\n- Already has dash\n',
      })

      // When file is new
      vi.mocked(deps.readMemory).mockRejectedValueOnce(new Error('not found'))
      const newFilePreview = await addTool.preview!(
        { file: 'habits.md', fact: 'Wakes up at 7am' },
        new AbortController().signal
      )
      expect(newFilePreview).toEqual({
        kind: 'file-change',
        path: 'memory/habits.md',
        before: null,
        after: '# Habits\n\n- Wakes up at 7am\n',
      })

      vi.mocked(deps.readMemory).mockRejectedValueOnce(new Error('not found'))
      const describedPreview = await addTool.preview!(
        {
          file: 'home-renovation.md',
          fact: 'Kitchen is done',
          description: 'Apartment renovation plans',
          section: '## Progress',
        },
        new AbortController().signal
      )
      expect(describedPreview).toMatchObject({
        after:
          '# Home Renovation\n\nApartment renovation plans\n\n## Progress\n\n- Kitchen is done\n',
      })
    })

    it('generates file diff preview for memory_replace and memory_rewrite', async () => {
      const deps = createFakeMemoryDeps()
      const provider = createMemoryToolProvider(deps)
      const tools = await provider.tools({
        ...toolContext('prof-1'),
        modelId: 'gpt-4',
        memoryMode: 'auto',
      })
      const replaceTool = tools.find((t) => t.name === 'memory_replace')!
      const rewriteTool = tools.find((t) => t.name === 'memory_rewrite')!

      const replacePreview = await replaceTool.preview!(
        {
          file: 'health.md',
          old: 'Allergy to dust',
          new: 'Severe dust allergy',
        },
        new AbortController().signal
      )
      expect(replacePreview).toEqual({
        kind: 'file-change',
        path: 'memory/health.md',
        before: '# Health\n- Allergy to dust',
        after: '# Health\n- Severe dust allergy',
      })

      const rewritePreview = await rewriteTool.preview!(
        { file: 'core.md', content: '# Rewritten' },
        new AbortController().signal
      )
      expect(rewritePreview).toEqual({
        kind: 'file-change',
        path: 'memory/core.md',
        before: '# Core\n- Fact 1',
        after: '# Rewritten',
      })
    })
  })

  describe('registry integration', () => {
    it('runs the memory of a profile without asking', async () => {
      const provider = createMemoryToolProvider(createFakeMemoryDeps())
      const registry = createChatToolRegistry({
        providers: () => [provider],
        policy: createChatToolPolicy({ canAsk: true }),
      })
      const toolSet = await registry.resolve({
        ...toolContext('prof-1'),
        modelId: 'gpt-4',
        memoryMode: 'auto',
      })
      const decide = (toolSet!.toolApproval as (options: unknown) => unknown)({
        toolCall: {
          toolCallId: 'c1',
          toolName: 'memory_add',
          input: { file: 'health.md', fact: 'Fact' },
        },
      })
      expect(decide).toBe('approved')
      // "Ask AI" has no memory
      expect(
        await registry.resolve({
          ...toolContext(null),
          modelId: 'gpt-4',
          memoryMode: 'auto',
        })
      ).toBeNull()
    })
  })
})
