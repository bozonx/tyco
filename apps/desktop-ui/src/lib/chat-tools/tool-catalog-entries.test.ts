import { describe, expect, it } from 'vitest'

import { CORE_CATALOG, toolSourceInfo } from './tool-catalog-entries'

const t = (key: string, params?: Record<string, unknown>) =>
  params ? `${key} ${JSON.stringify(params)}` : key

describe('tool catalog entries', () => {
  it('tells what a source is for and what is important about it', () => {
    const files = CORE_CATALOG.find((entry) => entry.source.id === 'files')!
    expect(toolSourceInfo(files, t)).toBe(
      'chatTools.files.groupHint\n\nchatTools.files.groupNotes'
    )
  })

  it('adds the permissions of a plugin and leaves out what is missing', () => {
    expect(
      toolSourceInfo(
        {
          source: { kind: 'plugin', id: 'p' },
          description: 'Does things',
          icon: 'mdi:puzzle',
          tools: [],
          capabilities: ['net'],
        },
        t
      )
    ).toBe(
      'Does things\n\ntoolPermissions.pluginCapabilities {"capabilities":"net"}'
    )
    expect(
      toolSourceInfo(
        { source: { kind: 'plugin', id: 'p' }, icon: 'mdi:puzzle', tools: [] },
        t
      )
    ).toBeUndefined()
  })
})
