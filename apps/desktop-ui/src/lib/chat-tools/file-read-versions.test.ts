import { describe, expect, it } from 'vitest'

import {
  createFileReadVersions,
  MAX_TRACKED_CONVERSATIONS,
  MAX_TRACKED_FILES,
  normalizeFilePath,
} from './file-read-versions'

describe('file-read-versions', () => {
  it('normalizes paths as Rust gives them back', () => {
    expect(normalizeFilePath('./workspace//a\\b.md')).toBe('workspace/a/b.md')
    expect(normalizeFilePath('')).toBe('')
  })

  it('keeps a version per conversation under every path of the file', () => {
    const versions = createFileReadVersions()
    versions.note('chat', ['workspace/link.md', 'workspace/real.md'], 'v1')
    expect(versions.get('chat', 'workspace/link.md')).toBe('v1')
    expect(versions.get('chat', './workspace/real.md')).toBe('v1')
    expect(versions.get('other', 'workspace/real.md')).toBeUndefined()
  })

  it('forgets a file or a whole folder', () => {
    const versions = createFileReadVersions()
    versions.note('chat', ['workspace/docs/a.md'], 'a')
    versions.note('chat', ['workspace/docs-old.md'], 'b')
    versions.forget('chat', 'workspace/docs')
    expect(versions.get('chat', 'workspace/docs/a.md')).toBeUndefined()
    expect(versions.get('chat', 'workspace/docs-old.md')).toBe('b')
  })

  it('drops the least recently used conversations and files', () => {
    const versions = createFileReadVersions()
    for (let index = 0; index <= MAX_TRACKED_CONVERSATIONS; index += 1)
      versions.note(`chat-${index}`, ['workspace/a.md'], 'v')
    expect(versions.get('chat-0', 'workspace/a.md')).toBeUndefined()
    expect(versions.get('chat-1', 'workspace/a.md')).toBe('v')

    for (let index = 0; index <= MAX_TRACKED_FILES; index += 1)
      versions.note('chat-1', [`workspace/${index}.md`], 'v')
    expect(versions.get('chat-1', 'workspace/0.md')).toBeUndefined()
    expect(versions.get('chat-1', `workspace/${MAX_TRACKED_FILES}.md`)).toBe(
      'v'
    )
  })
})
