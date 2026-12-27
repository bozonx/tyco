import { describe, expect, it } from 'vitest'
import type { HttpOriginApproval } from '@tyco/shared'

import {
  findHttpOriginApproval,
  httpApprovalCoversLeakTarget,
  httpApprovalCoversSecrets,
  httpOriginAccessCovers,
  isHttpRequestCoveredByApproval,
  isHttpRequestExplicitlyApproved,
  mergeHttpOriginApproval,
  removeHttpOriginApproval,
} from './http-origin-approval'

describe('httpOriginAccessCovers', () => {
  it('treats write as covering both read and write, and read as read-only', () => {
    expect(httpOriginAccessCovers('write', 'read')).toBe(true)
    expect(httpOriginAccessCovers('write', 'write')).toBe(true)
    expect(httpOriginAccessCovers('read', 'read')).toBe(true)
    expect(httpOriginAccessCovers('read', 'write')).toBe(false)
    expect(httpOriginAccessCovers(undefined, 'read')).toBe(false)
    expect(httpOriginAccessCovers(undefined, 'write')).toBe(false)
  })
})

describe('httpApprovalCoversSecrets', () => {
  it('covers empty secrets without a rule and checks subset membership otherwise', () => {
    expect(httpApprovalCoversSecrets(undefined, [])).toBe(true)
    expect(httpApprovalCoversSecrets(undefined, ['tok'])).toBe(false)
    const rule: HttpOriginApproval = {
      origin: 'https://api.example.com',
      addressClass: 'public',
      secretVariableIds: ['a', 'b'],
    }
    expect(httpApprovalCoversSecrets(rule, [])).toBe(true)
    expect(httpApprovalCoversSecrets(rule, ['a'])).toBe(true)
    expect(httpApprovalCoversSecrets(rule, ['a', 'b'])).toBe(true)
    expect(httpApprovalCoversSecrets(rule, ['a', 'c'])).toBe(false)
  })
})

describe('isHttpRequestCoveredByApproval', () => {
  const origin = 'https://api.example.com'

  it('requires secret binding even when the network row is allow', () => {
    const req = {
      origin,
      addressClass: 'public' as const,
      access: 'read' as const,
      secretVariableIds: ['tok'],
    }
    expect(isHttpRequestCoveredByApproval([], req, true)).toBe(false)
    const bound: HttpOriginApproval = {
      origin,
      addressClass: 'public',
      secretVariableIds: ['tok'],
    }
    expect(isHttpRequestCoveredByApproval([bound], req, true)).toBe(true)
    expect(isHttpRequestCoveredByApproval([bound], req, false)).toBe(false)
  })

  it('matches both origin (including scheme) and addressClass', () => {
    const rule: HttpOriginApproval = {
      origin: 'https://api.example.com',
      addressClass: 'public',
      access: 'write',
      secretVariableIds: ['tok'],
    }
    expect(
      isHttpRequestCoveredByApproval(
        [rule],
        {
          origin: 'http://api.example.com',
          addressClass: 'public',
          access: 'read',
          secretVariableIds: ['tok'],
        },
        false
      )
    ).toBe(false)
    expect(
      isHttpRequestCoveredByApproval(
        [rule],
        {
          origin: 'https://api.example.com',
          addressClass: 'private',
          access: 'read',
          secretVariableIds: ['tok'],
        },
        false
      )
    ).toBe(false)
  })

  it('allows write rule to cover read and requests with fewer or no secrets', () => {
    const rule: HttpOriginApproval = {
      origin,
      addressClass: 'public',
      access: 'write',
      secretVariableIds: ['tok'],
    }
    expect(
      isHttpRequestCoveredByApproval(
        [rule],
        {
          origin,
          addressClass: 'public',
          access: 'read',
          secretVariableIds: [],
        },
        false
      )
    ).toBe(true)
    expect(
      isHttpRequestCoveredByApproval(
        [rule],
        {
          origin,
          addressClass: 'public',
          access: 'write',
          secretVariableIds: ['tok'],
        },
        false
      )
    ).toBe(true)
  })
})

describe('isHttpRequestExplicitlyApproved', () => {
  it('returns false when only the network row allows without an origin rule', () => {
    const req = {
      origin: 'https://api.example.com',
      addressClass: 'public' as const,
      access: 'write' as const,
      secretVariableIds: [],
    }
    expect(isHttpRequestExplicitlyApproved([], req, true)).toBe(false)
    const rule: HttpOriginApproval = {
      origin: 'https://api.example.com',
      addressClass: 'public',
      access: 'write',
    }
    expect(isHttpRequestExplicitlyApproved([rule], req, true)).toBe(true)
  })
})

describe('mergeHttpOriginApproval', () => {
  it('merges access (escalating read to write) and deduplicates secrets for the same origin and class', () => {
    let list: HttpOriginApproval[] = []
    list = mergeHttpOriginApproval(list, {
      origin: 'https://api.example.com',
      addressClass: 'public',
      access: 'read',
      secretVariableIds: ['a'],
    })
    list = mergeHttpOriginApproval(list, {
      origin: 'https://api.example.com',
      addressClass: 'public',
      access: 'write',
      secretVariableIds: ['a', 'b'],
    })
    expect(list).toEqual([
      {
        origin: 'https://api.example.com',
        addressClass: 'public',
        access: 'write',
        secretVariableIds: ['a', 'b'],
      },
    ])
  })

  it('keeps secret-only rules without access when merging two secret bindings', () => {
    let list: HttpOriginApproval[] = []
    list = mergeHttpOriginApproval(list, {
      origin: 'https://api.example.com',
      addressClass: 'public',
      secretVariableIds: ['a'],
    })
    list = mergeHttpOriginApproval(list, {
      origin: 'https://api.example.com',
      addressClass: 'public',
      secretVariableIds: ['b'],
    })
    expect(list).toEqual([
      {
        origin: 'https://api.example.com',
        addressClass: 'public',
        secretVariableIds: ['a', 'b'],
      },
    ])
  })

  it('keeps separate entries for different schemes or address classes', () => {
    let list: HttpOriginApproval[] = []
    list = mergeHttpOriginApproval(list, {
      origin: 'https://api.example.com',
      addressClass: 'public',
      access: 'read',
    })
    list = mergeHttpOriginApproval(list, {
      origin: 'http://api.example.com',
      addressClass: 'public',
      access: 'read',
    })
    expect(list).toHaveLength(2)
  })
})

describe('removeHttpOriginApproval & findHttpOriginApproval', () => {
  it('finds and removes by origin and optional addressClass', () => {
    const list: HttpOriginApproval[] = [
      { origin: 'https://a.test', addressClass: 'public', access: 'read' },
      { origin: 'https://a.test', addressClass: 'private', access: 'write' },
      { origin: 'https://b.test', addressClass: 'public', access: 'read' },
    ]
    expect(
      findHttpOriginApproval(list, 'https://a.test', 'private')?.access
    ).toBe('write')
    expect(
      removeHttpOriginApproval(list, 'https://a.test', 'public')
    ).toHaveLength(2)
    expect(removeHttpOriginApproval(list, 'https://a.test')).toHaveLength(1)
  })
})

describe('httpApprovalCoversLeakTarget', () => {
  it('covers origin:<origin> when an approval exists for that origin', () => {
    const list: HttpOriginApproval[] = [
      {
        origin: 'https://api.example.com',
        addressClass: 'public',
        access: 'read',
      },
    ]
    expect(
      httpApprovalCoversLeakTarget(list, 'origin:https://api.example.com')
    ).toBe(true)
    expect(
      httpApprovalCoversLeakTarget(list, 'origin:http://api.example.com')
    ).toBe(false)
    expect(httpApprovalCoversLeakTarget(list, 'host:api.example.com')).toBe(
      false
    )
  })
})

describe('isHttpRequestExplicitlyApproved', () => {
  it('does not treat a read-only origin approval as covering write even when network row is allow', () => {
    const approvals: HttpOriginApproval[] = [
      {
        origin: 'https://api.example.com',
        addressClass: 'public',
        access: 'read',
      },
    ]
    expect(
      isHttpRequestExplicitlyApproved(
        approvals,
        {
          origin: 'https://api.example.com',
          addressClass: 'public',
          access: 'read',
          secretVariableIds: [],
        },
        true
      )
    ).toBe(true)
    expect(
      isHttpRequestExplicitlyApproved(
        approvals,
        {
          origin: 'https://api.example.com',
          addressClass: 'public',
          access: 'write',
          secretVariableIds: [],
        },
        true
      )
    ).toBe(false)
  })
})
