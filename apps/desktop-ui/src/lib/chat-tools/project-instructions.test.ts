import type { AiFileRoot } from '@tyco/shared'
import { describe, expect, it, vi } from 'vitest'

import {
  createProjectInstructions,
  type ReadInstructionText,
} from './project-instructions'

const roots: AiFileRoot[] = [
  { path: 'workspace', read: 'allow', write: 'allow', delete: 'allow' },
  {
    path: 'projects/site',
    name: 'Site',
    read: 'allow',
    write: 'ask',
    delete: 'ask',
  },
]

function reader(files: Record<string, string>) {
  return vi.fn<ReadInstructionText>(async (path, maxCharacters) => {
    const text = files[path]
    if (text === undefined) return undefined
    return {
      text: text.slice(0, maxCharacters),
      isCut: text.length > maxCharacters,
    }
  })
}

describe('project instructions', () => {
  it('looks into the folders on the way to a path, the nearer last', async () => {
    const instructions = createProjectInstructions()
    const read = reader({
      'projects/site/docs/CLAUDE.md': 'Short sentences.',
      'projects/site/docs/guide/AGENTS.md': 'Keep the glossary.',
    })
    const pending = await instructions.pending(
      'chat',
      roots,
      [{ path: 'projects/site/docs/guide', isFolder: true }],
      10_000,
      read
    )
    expect(pending.folders).toEqual([
      'projects/site',
      'projects/site/docs',
      'projects/site/docs/guide',
    ])
    expect(pending.text.indexOf('CLAUDE.md')).toBeLessThan(
      pending.text.indexOf('guide/AGENTS.md')
    )
    // the top has no file, as its root says: nothing is read there
    expect(read).not.toHaveBeenCalledWith(
      'projects/site/AGENTS.md',
      expect.anything()
    )
    // AGENTS.md comes first where both could be
    expect(read.mock.calls.map(([path]) => path)).toEqual([
      'projects/site/docs/AGENTS.md',
      'projects/site/docs/CLAUDE.md',
      'projects/site/docs/guide/AGENTS.md',
    ])

    instructions.note('chat', pending.folders)
    const again = await instructions.pending(
      'chat',
      roots,
      [{ path: 'projects/site/docs/guide/a.md', isFolder: false }],
      10_000,
      read
    )
    expect(again).toEqual({ text: '', folders: [] })
    // another conversation is given them anew
    const other = await instructions.pending(
      'other',
      roots,
      [{ path: 'projects/site/docs/a.md', isFolder: false }],
      10_000,
      read
    )
    expect(other.text).toContain('Short sentences.')
  })

  it('cuts a long file and leaves the workspace alone', async () => {
    const instructions = createProjectInstructions()
    const read = reader({ 'projects/site/sub/AGENTS.md': 'x'.repeat(50) })
    const pending = await instructions.pending(
      'chat',
      roots,
      [
        { path: 'workspace/sub/a.md', isFolder: false },
        { path: 'projects/site/sub/a.md', isFolder: false },
      ],
      20,
      read
    )
    expect(pending.text).toContain('x'.repeat(20))
    expect(pending.text).not.toContain('x'.repeat(21))
    expect(pending.text).toContain(
      'Only the start of projects/site/sub/AGENTS.md'
    )
    expect(read).not.toHaveBeenCalledWith(
      expect.stringMatching(/^workspace/),
      expect.anything()
    )
  })
  it('does not read project instructions after the project is disconnected', async () => {
    const instructions = createProjectInstructions()
    const files = [{ path: 'projects/site/docs/guide.md', isFolder: false }]
    const read = reader({
      'projects/site/docs/AGENTS.md': 'Apply the site glossary.',
    })
    const before = await instructions.pending('chat', roots, files, 1000, read)
    expect(before.text).toContain('Apply the site glossary.')

    read.mockClear()
    const remainingRoots = roots.filter(({ path }) => path !== 'projects/site')
    const after = await instructions.pending(
      'chat',
      remainingRoots,
      files,
      1000,
      read
    )
    expect(after).toEqual({ text: '', folders: [] })
    expect(read).not.toHaveBeenCalled()
  })
})
