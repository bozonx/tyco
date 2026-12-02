import { describe, expect, it } from 'vitest'

import {
  effectiveProfileFilesAccess,
  isDeviceHttpApproval,
  mergedProfileHttpApprovals,
  raisedProfileFilesAccess,
  withAddedProfileHttpApproval,
  withAddedProfileLeakTarget,
  withDeviceProfileHttpSettings,
  withRemovedProfileHttpApproval,
  withRemovedProfileLeakTarget,
} from './profile-chat-approvals'

describe('profile-chat-approvals', () => {
  it('defaults profileFilesAccess to readAndCreate and only raises it', () => {
    expect(effectiveProfileFilesAccess(undefined)).toBe('readAndCreate')
    expect(raisedProfileFilesAccess(undefined, 'write')).toBe('write')
    expect(raisedProfileFilesAccess('write', 'full')).toBe('full')
    expect(raisedProfileFilesAccess('full', 'write')).toBe('full')
  })

  it('splits HTTP approvals into shared (public) and device (private/loopback)', () => {
    expect(isDeviceHttpApproval({ addressClass: 'public' })).toBe(false)
    expect(isDeviceHttpApproval({ addressClass: 'private' })).toBe(true)
    expect(isDeviceHttpApproval({ addressClass: 'loopback' })).toBe(true)

    const pub = withAddedProfileHttpApproval(undefined, undefined, {
      origin: 'https://api.example.com',
      addressClass: 'public',
      access: 'read',
    })
    expect(pub.shared?.http).toEqual([
      {
        origin: 'https://api.example.com',
        addressClass: 'public',
        access: 'read',
      },
    ])
    expect(pub.device).toBeUndefined()

    const local = withAddedProfileHttpApproval(pub.shared, pub.device, {
      origin: 'http://localhost:8080',
      addressClass: 'loopback',
      access: 'write',
      secretVariableIds: ['tok'],
    })
    expect(local.shared).toEqual(pub.shared)
    expect(local.device?.chatApprovals).toEqual([
      {
        origin: 'http://localhost:8080',
        addressClass: 'loopback',
        access: 'write',
        secretVariableIds: ['tok'],
      },
    ])
    expect(mergedProfileHttpApprovals(local.shared, local.device)).toHaveLength(
      2
    )

    const removedLocal = withRemovedProfileHttpApproval(
      local.shared,
      local.device,
      'http://localhost:8080',
      'loopback'
    )
    expect(removedLocal.device).toBeUndefined()
    expect(removedLocal.shared).toEqual(pub.shared)

    const removedPublic = withRemovedProfileHttpApproval(
      removedLocal.shared,
      removedLocal.device,
      'https://api.example.com',
      'public'
    )
    expect(removedPublic.shared).toBeUndefined()
  })

  it('adds and removes deduplicated leak targets', () => {
    const added = withAddedProfileLeakTarget(undefined, 'host:docs.rs')
    expect(added.leakTargets).toEqual(['host:docs.rs'])
    const dup = withAddedProfileLeakTarget(added, 'host:docs.rs')
    expect(dup.leakTargets).toEqual(['host:docs.rs'])
    const removed = withRemovedProfileLeakTarget(dup, 'host:docs.rs')
    expect(removed).toBeUndefined()
  })

  it('writes and cleans up device profile HTTP settings in ToolCatalogSettings', () => {
    const withDevice = withDeviceProfileHttpSettings(undefined, 'p1', {
      access: {},
      chatApprovals: [
        { origin: 'http://nas.local', addressClass: 'private', access: 'read' },
      ],
    })
    expect(withDevice.httpLocal?.profiles?.p1?.chatApprovals).toHaveLength(1)

    const cleared = withDeviceProfileHttpSettings(withDevice, 'p1', undefined)
    expect(cleared.httpLocal?.profiles?.p1).toBeUndefined()
  })
})
