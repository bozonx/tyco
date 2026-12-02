import { describe, expect, it } from 'vitest'

import type { AiProfile } from '@tyco/shared'

import {
  alwaysAllowedDeviceToolsPatchOf,
  alwaysAllowedProfilePatchOf,
} from './profile-always-allow'

describe('alwaysAllowedProfilePatchOf', () => {
  const profile: Pick<AiProfile, 'tools' | 'projectPermissions'> = {
    tools: { sources: {}, tools: {} },
    projectPermissions: {
      book: { read: 'allow', write: 'ask', delete: 'ask' },
    },
  }

  it('raises the tool and the project together', () => {
    expect(
      alwaysAllowedProfilePatchOf(
        {
          ...profile,
          tools: { sources: {}, tools: { 'core:files:write_file': 'ask' } },
        },
        [
          {
            kind: 'tool',
            source: { kind: 'core', id: 'files' },
            toolName: 'write_file',
          },
          { kind: 'project', projectId: 'book', operations: ['write'] },
        ]
      )
    ).toEqual({
      tools: { sources: {}, tools: { 'core:files:write_file': 'allow' } },
      projectPermissions: {
        book: { read: 'allow', write: 'allow', delete: 'ask' },
      },
    })
  })

  it('cannot grant access to an unconnected project', () => {
    expect(
      alwaysAllowedProfilePatchOf(profile, [
        { kind: 'project', projectId: 'other', operations: ['write'] },
      ])
    ).toBeUndefined()
  })

  it('changes nothing for a project the profile has no access to', () => {
    const denied = {
      ...profile,
      projectPermissions: {
        closed: { read: 'deny', write: 'deny', delete: 'deny' },
      } as const,
    }
    expect(
      alwaysAllowedProfilePatchOf(denied, [
        { kind: 'project', projectId: 'closed', operations: ['write'] },
      ])
    ).toBeUndefined()
  })

  it('raises profileFilesAccess and adds public HTTP / leakTarget approvals', () => {
    expect(
      alwaysAllowedProfilePatchOf(profile, [
        { kind: 'profileFiles', access: 'write' },
        {
          kind: 'httpOrigin',
          approval: {
            origin: 'https://api.example.com',
            addressClass: 'public',
            access: 'write',
            secretVariableIds: ['tok'],
          },
        },
        { kind: 'leakTarget', target: 'host:docs.rs' },
      ])
    ).toEqual({
      profileFilesAccess: 'write',
      chatApprovals: {
        http: [
          {
            origin: 'https://api.example.com',
            addressClass: 'public',
            access: 'write',
            secretVariableIds: ['tok'],
          },
        ],
        leakTargets: ['host:docs.rs'],
      },
    })
  })

  it('routes private and loopback HTTP approvals to device-local tools.httpLocal', () => {
    const localTarget = {
      kind: 'httpOrigin' as const,
      approval: {
        origin: 'http://localhost:8080',
        addressClass: 'loopback' as const,
        access: 'read' as const,
      },
    }
    expect(alwaysAllowedProfilePatchOf(profile, [localTarget])).toBeUndefined()
    const toolsPatch = alwaysAllowedDeviceToolsPatchOf(undefined, 'p1', [
      localTarget,
    ])
    expect(toolsPatch?.httpLocal?.profiles?.p1?.chatApprovals).toEqual([
      localTarget.approval,
    ])
  })
})
