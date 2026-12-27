import { describe, expect, it, vi } from 'vitest'

import { createProjectToolProvider } from './project-tools'

describe('createProjectToolProvider', () => {
  it('offers create_project only in profile scope', () => {
    const provider = createProjectToolProvider(vi.fn())
    expect(
      provider.tools({
        scope: { kind: 'askAi' },
        callContext: { kind: 'askAi' },
      } as never)
    ).toEqual([])
    expect(
      provider.tools({
        scope: { kind: 'profile', profile: { id: 'p1', name: 'P' } as never },
        callContext: { kind: 'profile', profileId: 'p1' },
      } as never)
    ).toHaveLength(1)
  })

  it('validates empty names, checks abort signal, and returns bounded id and path', async () => {
    const create = vi
      .fn()
      .mockResolvedValue({
        id: 'ws1:proj-1',
        name: 'Notes',
        isExternal: false,
        revision: '1',
      })
    const provider = createProjectToolProvider(create)
    const [tool] = await provider.tools({
      scope: { kind: 'profile', profile: { id: 'ws1:p1', name: 'P' } as never },
      callContext: { kind: 'profile', profileId: 'ws1:p1' },
    } as never)

    expect(tool.isAllowedForSession?.({} as never, {} as never)).toBe(false)

    const aborted = new AbortController()
    aborted.abort(new Error('stopped'))
    await expect(
      tool.execute({ name: 'Notes' }, {
        signal: aborted.signal,
        toolCallId: 'tc1',
      } as never)
    ).rejects.toThrow('stopped')

    await expect(
      tool.execute({ name: '   ' }, {
        signal: new AbortController().signal,
        toolCallId: 'tc1',
      } as never)
    ).rejects.toThrow('Project name cannot be empty')

    const output = await tool.execute({ name: '  Notes  ' }, {
      signal: new AbortController().signal,
      toolCallId: 'tc1',
    } as never)
    expect(JSON.parse(String(output))).toEqual({
      id: 'ws1:proj-1',
      path: 'projects/proj-1/',
    })
    expect(create).toHaveBeenCalledWith(
      { kind: 'profile', profileId: 'ws1:p1' },
      'Notes',
      expect.stringMatching(/:tc1$/)
    )
  })
})
