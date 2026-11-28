import { describe, expect, it } from 'vitest'
import type { ProfileMemoryTopic } from '@tyco/shared'

import {
  buildProfileMemoryBlock,
  clipCoreMemory,
  CORE_MEMORY_LIMIT_CHARACTERS,
  countMemoryCharacters,
  detectMemoryWarnings,
  estimateMemoryTokens,
  formatMemoryTopicSize,
  formatTopicsList,
  memoryLimitCharacters,
  needsMemoryCompaction,
  TOPIC_MEMORY_LIMIT_CHARACTERS,
} from './chat-profile-memory'

describe('chat-profile-memory', () => {
  it('estimates tokens from characters, counted as Rust counts them', () => {
    expect(estimateMemoryTokens('abc')).toBe(1)
    expect(estimateMemoryTokens('abcdef')).toBe(2)
    expect(countMemoryCharacters('я😀')).toBe(2)
  })

  it('compacts a file past 80% of its limit', () => {
    expect(memoryLimitCharacters('core.md')).toBe(CORE_MEMORY_LIMIT_CHARACTERS)
    expect(memoryLimitCharacters('health.md')).toBe(
      TOPIC_MEMORY_LIMIT_CHARACTERS
    )
    expect(needsMemoryCompaction('core.md', 4000)).toBe(false)
    expect(needsMemoryCompaction('core.md', 4001)).toBe(true)
    expect(needsMemoryCompaction('health.md', 4001)).toBe(false)
    expect(needsMemoryCompaction('health.md', 12_801)).toBe(true)
  })

  it('formats topic sizes in KB and MB', () => {
    expect(formatMemoryTopicSize(400, 'en-US')).toBe('0.4 kB')
    expect(formatMemoryTopicSize(2150, 'en-US')).toBe('2.1 kB')
    expect(formatMemoryTopicSize(1024 * 1024 * 1.5, 'en-US')).toBe('1.5 MB')
  })

  it('formats topics list with descriptions or titles', () => {
    const topics: ProfileMemoryTopic[] = [
      {
        file: 'health.md',
        title: 'Health',
        description: 'История болезней и анализы',
        bytes: 2150,
        characters: 2150,
        updatedAt: 1,
      },
      {
        file: 'preferences.md',
        title: 'Preferences',
        description: 'Стиль ответов',
        bytes: 410,
        characters: 410,
        updatedAt: 1,
      },
      {
        file: 'notes.md',
        title: 'Notes',
        bytes: 1024,
        characters: 1024,
        updatedAt: 1,
      },
    ]

    expect(formatTopicsList(topics)).toBe(
      `- health.md — История болезней и анализы (~717 tokens)\n- preferences.md — Стиль ответов (~137 tokens)\n- notes.md — Notes (~342 tokens)`
    )
    expect(formatTopicsList([])).toBe('(no topics yet)')
  })

  it('does not clip core.md within hard limit', () => {
    const content = '# Core\n- Fact 1\n- Fact 2'
    const result = clipCoreMemory(content)
    expect(result.isClipped).toBe(false)
    expect(result.text).toBe(content)
  })

  it('clips core.md over its limit', () => {
    const longContent = 'word\n'.repeat(CORE_MEMORY_LIMIT_CHARACTERS)
    const result = clipCoreMemory(longContent)
    expect(result.isClipped).toBe(true)
    expect(result.text.length).toBeLessThanOrEqual(CORE_MEMORY_LIMIT_CHARACTERS)
  })

  it('tells the model only of a clipped core.md', () => {
    expect(detectMemoryWarnings({ isCoreClipped: false })).toEqual([])
    const [warning] = detectMemoryWarnings({ isCoreClipped: true })
    expect(warning).toContain('memory_read')
    expect(warning).not.toContain('memory_rewrite')
  })

  it('builds full profile memory block according to spec', () => {
    const topics: ProfileMemoryTopic[] = [
      {
        file: 'health.md',
        title: 'Health',
        description: 'История болезней и анализы',
        bytes: 2150,
        characters: 2150,
        updatedAt: 1,
      },
      {
        file: 'preferences.md',
        title: 'Preferences',
        description: 'Стиль ответов',
        bytes: 410,
        characters: 410,
        updatedAt: 1,
      },
    ]

    const coreText = '# Ядро памяти\n\n## О пользователе\n- Имя: Иван'
    const memoryContext = buildProfileMemoryBlock({ coreText, topics })

    expect(memoryContext.block).toContain('<profile_memory>')
    expect(memoryContext.block).toContain(
      'Notes about the user saved in earlier conversations.'
    )
    expect(memoryContext.block).toContain('<core>\n' + coreText + '\n</core>')
    expect(memoryContext.block).toContain(
      '- health.md — История болезней и анализы (~717 tokens)'
    )
    expect(memoryContext.block).toContain('</profile_memory>')
  })
})
