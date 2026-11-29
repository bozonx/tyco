import { describe, expect, it } from 'vitest'

import {
  assumedClassOfHost,
  emptyHttpSettings,
  hasRuleFor,
  httpAccessOf,
  isDeviceLocalOrigin,
  mergedHttpSettings,
  normalizedOrigin,
  splitHttpSettings,
  withHttpRule,
  withSecretVariable,
} from './http-access'

describe('http-access', () => {
  it('assumes the class of a host as Rust does', () => {
    expect(assumedClassOfHost('localhost')).toBe('loopback')
    expect(assumedClassOfHost('127.0.0.1')).toBe('loopback')
    expect(assumedClassOfHost('[::1]')).toBe('loopback')
    expect(assumedClassOfHost('[::ffff:7f00:1]')).toBe('loopback')
    expect(assumedClassOfHost('192.168.1.10')).toBe('private')
    expect(assumedClassOfHost('[fd00::1]')).toBe('private')
    expect(assumedClassOfHost('169.254.169.254')).toBe('blocked')
    expect(assumedClassOfHost('[64:ff9b::a9fe:a9fe]')).toBe('blocked')
    expect(assumedClassOfHost('api.example.com')).toBe('public')
    expect(assumedClassOfHost('8.8.8.8')).toBe('public')
  })

  it('has the defaults of each context', () => {
    expect(httpAccessOf('profile', undefined, true, 'public')).toBe('regular')
    expect(httpAccessOf('profile', undefined, false, 'public')).toBe('askEach')
    expect(httpAccessOf('profile', undefined, true, 'private')).toBe('askEach')
    expect(httpAccessOf('profile', undefined, true, 'blocked')).toBe('off')
    expect(httpAccessOf('aiCommand', undefined, true, 'public')).toBe('regular')
    expect(httpAccessOf('aiCommand', undefined, false, 'loopback')).toBe('off')
    const asking = {
      ...emptyHttpSettings(),
      access: { loopback: 'askEach' as const },
    }
    expect(httpAccessOf('aiCommand', asking, false, 'loopback')).toBe('off')
  })

  it('keeps local destinations on the device', () => {
    const settings = withHttpRule(
      withHttpRule(emptyHttpSettings(), {
        origin: 'https://api.example.com',
        methods: ['GET'],
        addressClass: 'public',
      }),
      {
        origin: 'http://localhost:3000',
        methods: ['POST'],
        addressClass: 'loopback',
      }
    )
    settings.access = { loopback: 'regular', internetHttp: 'off' }
    const { shared, device } = splitHttpSettings(settings)
    expect(shared.rules.map((rule) => rule.origin)).toEqual([
      'https://api.example.com',
    ])
    expect(shared.access).toEqual({ internetHttp: 'off' })
    expect(device.rules.map((rule) => rule.origin)).toEqual([
      'http://localhost:3000',
    ])
    expect(device.access).toEqual({ loopback: 'regular' })
    expect(mergedHttpSettings(shared, device).rules).toHaveLength(2)
    // the shared part never decides a local destination
    expect(
      mergedHttpSettings(
        { ...shared, access: { loopback: 'regular' } },
        undefined
      ).access.loopback
    ).toBeUndefined()
    expect(isDeviceLocalOrigin('http://nas:5000')).toBe(true)
    expect(isDeviceLocalOrigin('https://api.example.com')).toBe(false)
  })

  it('grants secret variables in the shared part only', () => {
    const granted = withSecretVariable(
      withSecretVariable(undefined, 'a', true),
      'b',
      true
    )
    expect(granted.secretVariableIds).toEqual(['a', 'b'])
    expect(withSecretVariable(granted, 'a', false).secretVariableIds).toEqual([
      'b',
    ])
    const { shared, device } = splitHttpSettings(granted)
    expect(shared.secretVariableIds).toEqual(['a', 'b'])
    expect(device.secretVariableIds).toEqual([])
    expect(
      mergedHttpSettings(shared, { ...device, secretVariableIds: ['c'] })
        .secretVariableIds
    ).toEqual(['a', 'b'])
  })

  it('merges methods into the rule of the same origin and class', () => {
    const rule = {
      origin: 'https://a.example',
      addressClass: 'public' as const,
    }
    const settings = withHttpRule(
      withHttpRule(undefined, { ...rule, methods: ['POST'] }),
      { ...rule, methods: ['GET', 'HEAD'] }
    )
    expect(settings.rules).toEqual([
      { ...rule, methods: ['GET', 'HEAD', 'POST'] },
    ])
    expect(hasRuleFor(settings, 'POST', rule.origin, 'public')).toBe(true)
    // a rule covers only its class
    expect(hasRuleFor(settings, 'POST', rule.origin, 'private')).toBe(false)
    expect(hasRuleFor(settings, 'DELETE', rule.origin, 'public')).toBe(false)
  })

  it('normalizes origins', () => {
    expect(normalizedOrigin('https://API.example.com/')).toBe(
      'https://api.example.com'
    )
    expect(normalizedOrigin('https://example.com:443')).toBe(
      'https://example.com'
    )
    expect(normalizedOrigin('http://localhost:3000')).toBe(
      'http://localhost:3000'
    )
    expect(normalizedOrigin('https://example.com/path')).toBeUndefined()
    expect(normalizedOrigin('ftp://example.com')).toBeUndefined()
  })
})
