import { describe, expect, it } from 'vitest'

import { profileCapabilities } from './profile-capabilities'

describe('profileCapabilities', () => {
  it('includes profile files, web, commands and plugins when enabled', () => {
    const parts = profileCapabilities(
      {
        projectPermissions: {
          p1: { read: 'allow', write: 'allow', delete: 'ask' },
          p2: { read: 'allow', write: 'deny', delete: 'deny' },
        },
      },
      undefined,
      {
        projectIds: ['p1', 'p2'],
        commandIds: ['cmd1', 'cmd2'],
        pluginIds: ['plug1'],
      }
    )

    expect(parts).toEqual([
      { key: 'toolPermissions.summaryProfileFiles' },
      { key: 'toolPermissions.summaryProjects', params: { count: 2 } },
      { key: 'toolPermissions.summaryWeb' },
      { key: 'toolPermissions.summaryCommands', params: { count: 2 } },
      { key: 'toolPermissions.summaryPlugins', params: { count: 1 } },
    ])
  })

  it('uses summaryProjectsRead when all connected projects are read-only', () => {
    const parts = profileCapabilities(
      {
        projectPermissions: {
          p1: { read: 'allow', write: 'deny', delete: 'deny' },
        },
      },
      undefined,
      { projectIds: ['p1'] }
    )

    expect(parts).toContainEqual({
      key: 'toolPermissions.summaryProjectsRead',
      params: { count: 1 },
    })
  })

  it('omits sources disabled in global catalog or profile tools', () => {
    const parts = profileCapabilities(
      {
        tools: {
          sources: {
            'core:web': { isEnabled: false },
            'commands:commands': { isEnabled: false },
            'plugin:plug1': { isEnabled: false },
          },
          tools: {},
        },
        projectPermissions: {
          p1: { read: 'allow', write: 'allow', delete: 'ask' },
        },
      },
      { sources: { 'core:files': { isEnabled: false } }, tools: {} },
      { projectIds: ['p1'], commandIds: ['cmd1'], pluginIds: ['plug1'] }
    )

    expect(parts).toEqual([])
  })
})
