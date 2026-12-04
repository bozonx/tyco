import { describe, expect, it } from 'vitest'

import addressClasses from '../../../../../packages/shared/fixtures/http-address-classes.json'

import {
  assumedClassOfHost,
  httpAccessOf,
  isSecretVariablePicked,
  mergedHttpAccess,
  normalizedOrigin,
  sharedHttpAccess,
  splitHttpAccess,
  typedHttpOrigin,
  withCommandSecretVariable,
  withEveryHttpAccess,
  withPickedSecretVariables,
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

  it('classifies the addresses Rust classifies alike', () => {
    for (const [expected, addresses] of Object.entries(addressClasses))
      for (const address of addresses) {
        const host = address.includes(':') ? `[${address}]` : address
        // as `URL` writes the host
        const written = new URL(`http://${host}/`).hostname
        expect(assumedClassOfHost(written), address).toBe(expected)
      }
  })

  it('has the defaults of each context', () => {
    for (const [isHttps, addressClass] of [
      [true, 'public'],
      [false, 'public'],
      [true, 'private'],
      [false, 'loopback'],
    ] as const)
      expect(httpAccessOf('profile', undefined, isHttps, addressClass)).toBe(
        'ask'
      )
    expect(httpAccessOf('profile', undefined, true, 'blocked')).toBe('off')
    // a command reaches nothing until its settings allow it
    expect(httpAccessOf('aiCommand', undefined, true, 'public')).toBe('off')
    expect(
      httpAccessOf('aiCommand', { internetHttps: 'allow' }, true, 'public')
    ).toBe('allow')
    expect(httpAccessOf('aiCommand', undefined, false, 'public')).toBe('off')
    expect(httpAccessOf('aiCommand', undefined, false, 'loopback')).toBe('off')
    // nobody answers in a command: asking means no
    expect(
      httpAccessOf('aiCommand', { loopback: 'ask' }, false, 'loopback')
    ).toBe('off')
  })

  it('tells the access every destination shares', () => {
    expect(sharedHttpAccess('profile', undefined)).toBe('ask')
    expect(sharedHttpAccess('profile', withEveryHttpAccess('allow'))).toBe(
      'allow'
    )
    expect(sharedHttpAccess('profile', { loopback: 'off' })).toBe('mixed')
    expect(sharedHttpAccess('aiCommand', undefined)).toBe('off')
  })

  it('keeps local destinations on the device', () => {
    const { shared, device } = splitHttpAccess({
      loopback: 'allow',
      internetHttp: 'off',
    })
    expect(shared).toEqual({ internetHttp: 'off' })
    expect(device).toEqual({ access: { loopback: 'allow' } })
    expect(splitHttpAccess({ internetHttps: 'allow' }).device).toBeUndefined()
    expect(mergedHttpAccess(shared, device?.access)).toEqual({
      internetHttp: 'off',
      loopback: 'allow',
    })
    // the shared part never decides a local destination
    expect(mergedHttpAccess({ loopback: 'allow' }, undefined)).toEqual({})
  })

  it('filters secret variables for a profile and binds origins for a command', () => {
    // a profile gets no secret variable until it is picked
    expect(isSecretVariablePicked(undefined, 'a')).toBe(false)
    const picked = withPickedSecretVariables(undefined, ['a', 'b', 'a'])
    expect(picked.pickedSecretVariableIds).toEqual(['a', 'b'])
    expect(isSecretVariablePicked(picked, 'a')).toBe(true)
    expect(isSecretVariablePicked(picked, 'c')).toBe(false)
    const cleared = withPickedSecretVariables(picked, [])
    expect('pickedSecretVariableIds' in cleared).toBe(false)
    expect(isSecretVariablePicked(cleared, 'a')).toBe(false)
    const command = withCommandSecretVariable(
      withCommandSecretVariable(undefined, 'a', 'https://a.example'),
      'a',
      'https://b.example'
    )
    expect(command.secretVariables).toEqual([
      { variableId: 'a', origin: 'https://b.example' },
    ])
    expect(
      withCommandSecretVariable(command, 'a', undefined).secretVariables
    ).toEqual([])
  })

  it('reads a typed origin, https assumed', () => {
    expect(typedHttpOrigin(' api.example.com ')).toBe('https://api.example.com')
    expect(typedHttpOrigin('http://localhost:3000')).toBe(
      'http://localhost:3000'
    )
    expect(typedHttpOrigin('')).toBeNull()
    expect(typedHttpOrigin('https://api.example.com/v1')).toBeUndefined()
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
