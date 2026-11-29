import type { HttpToolOutput, ToolCallContext } from '@tyco/shared'
import { describe, expect, it, vi } from 'vitest'

import { createChatToolPolicy } from './chat-tool-policy'
import {
  createChatToolRegistry,
  type ChatToolContext,
} from './chat-tool-registry'
import {
  changedClassOf,
  type HttpToolSettings,
  createHttpToolProvider,
  formatHttpOutput,
  httpApprovalScope,
  httpCallOf,
  isPersonalHttpResult,
} from './http-tools'
import type { ToolScope } from './tool-catalog'

const OUTPUT: HttpToolOutput = {
  status: 200,
  statusText: 'OK',
  headers: { 'content-type': 'application/json' },
  body: '{"a":1}',
  isTruncated: false,
  bodyBytes: 7,
  isBinary: false,
  isSensitive: false,
}

const profileScope: ToolScope = {
  kind: 'profile',
  profileId: 'p1',
  settings: undefined,
  catalog: undefined,
}

const callContextOf = (scope: ToolScope): ToolCallContext =>
  scope.kind === 'profile'
    ? { kind: 'profile', profileId: 'p1' }
    : scope.kind === 'profileCommand'
      ? { kind: 'profileCommand', profileId: 'p1', commandId: 'c' }
      : { kind: 'aiCommand', commandId: 'c' }

function setup(
  settings: HttpToolSettings = { access: {}, variables: [] },
  scope: ToolScope = profileScope
) {
  const deps = {
    prepare: vi.fn(async () => ({
      handle: 'h1',
      method: 'GET',
      url: 'https://api.example.com/',
      origin: 'https://api.example.com',
      addressClass: 'public' as const,
      isEncrypted: true,
      headers: [],
      bodyBytes: 0,
      secretVariables: [],
    })),
    run: vi.fn(async () => OUTPUT),
    settingsOf: () => settings,
  }
  const policy = createChatToolPolicy({ canAsk: true })
  const context: ChatToolContext = {
    profileId: 'p1',
    modelId: 'm',
    scope,
    callContext: callContextOf(scope),
  }
  const registry = createChatToolRegistry({
    providers: () => [createHttpToolProvider(deps)],
    policy,
  })
  return { deps, policy, tools: registry.resolve(context) }
}

/** The approval decision of the AI SDK, as the registry gives it */
const approve = (set: { toolApproval: unknown }) => (request: unknown) =>
  (set.toolApproval as (request: unknown) => unknown)(request)

const call = (input: unknown, id = 'c1') => ({
  toolCall: { toolName: 'http_request', toolCallId: id, input },
})

describe('http-tools', () => {
  it('keys approvals by method kind, origin, secret variables and class', () => {
    const key = (input: unknown) => httpApprovalScope(httpCallOf(input)!)
    expect(key({ method: 'GET', url: 'https://api.example.com/a?b' })).toBe(
      'read:https://api.example.com:none'
    )
    expect(key({ method: 'head', url: 'https://api.example.com/x' })).toBe(
      'read:https://api.example.com:none'
    )
    expect(
      key({
        method: 'POST',
        url: 'https://api.example.com',
        headers: {
          Authorization: 'Bearer {{var:TOKEN}}',
          'X-Pair': '{{var:KEY}}:{{var:TOKEN}}',
        },
      })
    ).toBe('write:POST:https://api.example.com:KEY,TOKEN')
    expect(key({ method: 'GET', url: 'http://localhost:3000/' })).toBe(
      'read:http://localhost:3000:none:loopback'
    )
    expect(key({ method: 'GET', url: 'http://192.168.1.2/' })).toBe(
      'read:http://192.168.1.2:none:private'
    )
  })

  it('offers only "allow once" for a call with a secret variable, whatever the row', async () => {
    const set = (await setup({
      access: { internetHttps: 'allow' },
      variables: [{ name: 'TOKEN' }],
    }).tools)!
    const input = {
      method: 'GET',
      url: 'https://api.example.com/me',
      headers: { Authorization: 'Bearer {{var:TOKEN}}' },
    }
    expect(approve(set)(call(input) as never)).toBe('user-approval')
    const info = set.approvalInfo('http_request', input)
    expect(info.canAllowSession).toBe(false)
    expect(info.canAllowBatch).toBe(false)
    expect(info.alwaysAllow).toBeUndefined()
    // never unencrypted
    const plain = { ...input, url: 'http://api.example.com/me' }
    expect(approve(set)(call(plain, 'c2') as never)).toBe('denied')
    // the model is told the name only
    const description = set.definitions.get('http_request')!.description
    expect(description).toContain('TOKEN')
    expect(description).toContain('allows every call that sends one')
  })

  it('asks where the row asks, never offering "always allow"', async () => {
    const set = (await setup().tools)!
    const input = { method: 'POST', url: 'https://api.example.com/items' }
    expect(approve(set)(call(input) as never)).toBe('user-approval')
    const info = set.approvalInfo('http_request', input)
    expect(info.canAllowSession).toBe(false)
    expect(info.canAllowBatch).toBe(false)
    expect(info.alwaysAllow).toBeUndefined()
    const read = set.approvalInfo('http_request', {
      method: 'GET',
      url: 'https://api.example.com/items',
    })
    expect(read.canAllowSession).toBeUndefined()
    expect(read.alwaysAllow).toBeUndefined()
  })

  it('runs what its row allows, refuses what it turns off and asks about a leak', async () => {
    const { tools, policy } = setup({
      access: { internetHttps: 'allow', internetHttp: 'off' },
      variables: [],
    })
    const set = (await tools)!
    const post = { method: 'POST', url: 'https://api.example.com/items' }
    expect(approve(set)(call(post) as never)).toBe('approved')
    const plain = { method: 'GET', url: 'http://api.example.com/' }
    expect(approve(set)(call(plain, 'c2') as never)).toBe('denied')
    // once the chat holds personal data, any new origin asks
    policy.notePersonalData()
    expect(approve(set)(call(post, 'c3') as never)).toBe('user-approval')
    expect(set.approvalInfo('http_request', post).leakTarget).toBe(
      'origin:https://api.example.com'
    )
  })

  it('asks after untrusted content of another origin only', async () => {
    const { tools, policy } = setup({
      access: { internetHttps: 'allow' },
      variables: [],
    })
    const set = (await tools)!
    const post = { method: 'POST', url: 'https://api.example.com/items' }
    policy.noteUntrustedContent('origin:https://api.example.com')
    expect(approve(set)(call(post) as never)).toBe('approved')
    policy.noteUntrustedContent('origin:https://evil.example')
    expect(approve(set)(call(post, 'c2') as never)).toBe('user-approval')
    // a read without a secret variable does not ask for it
    const get = { method: 'GET', url: 'https://api.example.com/items' }
    expect(approve(set)(call(get, 'c3') as never)).toBe('approved')
  })

  it('never asks in an AI command and tells the variables with their origins', async () => {
    const set = (await setup(
      {
        access: {},
        variables: [{ name: 'TOKEN', origin: 'https://api.example.com' }],
      },
      {
        kind: 'aiCommand',
        commandId: 'c',
        tools: [{ sourceKind: 'core', sourceId: 'http' }],
        catalog: undefined,
      }
    ).tools)!
    const definition = set.definitions.get('http_request')!
    expect(definition.description).toContain(
      'TOKEN for https://api.example.com'
    )
    // Rust refuses what the command does not allow, with its reason
    expect(
      approve(set)(
        call({ method: 'DELETE', url: 'http://localhost/' }) as never
      )
    ).toBe('approved')
  })

  it('gives a profile command none of the profile secrets', async () => {
    const set = (await setup(
      { access: { internetHttps: 'allow' }, variables: [{ name: 'TOKEN' }] },
      {
        kind: 'profileCommand',
        profileId: 'p1',
        commandId: 'c',
        settings: undefined,
        catalog: undefined,
        extraTools: [],
      }
    ).tools)!
    const definition = set.definitions.get('http_request')!
    expect(definition.description).toContain('No secret variables')
    expect(
      approve(set)(
        call({ method: 'GET', url: 'https://api.example.com/' }) as never
      )
    ).toBe('approved')
  })

  it('reports the mark of sensitivity and reads it back', async () => {
    const { tools, deps } = setup()
    const set = (await tools)!
    deps.run.mockResolvedValueOnce({ ...OUTPUT, isSensitive: true })
    const notePersonalData = vi.fn()
    const output = await set.definitions
      .get('http_request')!
      .execute(
        { method: 'GET', url: 'https://api.example.com/' },
        {
          signal: new AbortController().signal,
          toolCallId: 'x',
          outputLimitCharacters: 52_000,
          notePersonalData,
        }
      )
    expect(notePersonalData).toHaveBeenCalled()
    expect(isPersonalHttpResult(String(output))).toBe(true)
    expect(isPersonalHttpResult(formatHttpOutput(OUTPUT))).toBe(false)
    // a stored result without the mark counts as personal
    expect(isPersonalHttpResult('{"status":200}')).toBe(true)
    expect(isPersonalHttpResult('not json')).toBe(true)
  })

  it('drops the chat approval when the address class changed', async () => {
    const { tools, deps } = setup()
    const set = (await tools)!
    deps.prepare.mockRejectedValueOnce({
      code: 'stale',
      message:
        'addressClassChanged: the host resolves to private, not public as the approval assumed',
    })
    const forgetApproval = vi.fn()
    await expect(
      set.definitions
        .get('http_request')!
        .execute(
          { method: 'GET', url: 'https://nas.example.com/' },
          {
            signal: new AbortController().signal,
            toolCallId: 'y',
            outputLimitCharacters: 52_000,
            forgetApproval,
          }
        )
    ).rejects.toBeDefined()
    expect(forgetApproval).toHaveBeenCalled()
    // the next call is keyed by the class Rust reported
    expect(
      set.approvalKey('http_request', {
        method: 'GET',
        url: 'https://nas.example.com/',
      })
    ).toBe('http_request:read:https://nas.example.com:none:private')
    expect(
      changedClassOf(
        new Error('addressClassChanged: the host resolves to loopback')
      )
    ).toBe('loopback')
  })
})

describe('http-tools approvals', () => {
  it('forgets the chat approval it was given, not the relearned key', async () => {
    const { tools, deps, policy } = setup()
    const set = (await tools)!
    const input = { method: 'GET', url: 'https://nas.example.com/' }
    const key = set.approvalKey('http_request', input)
    policy.answer(key, 'allow-session')
    expect(policy.isAllowedForSession(key)).toBe(true)
    deps.prepare.mockRejectedValueOnce(
      new Error('addressClassChanged: the host resolves to private, not public')
    )
    const tool = set.tools.http_request as unknown as {
      execute: (input: unknown, options: unknown) => Promise<unknown>
    }
    await expect(
      tool.execute(input, { toolCallId: 'z', messages: [] })
    ).rejects.toBeDefined()
    expect(policy.isAllowedForSession(key)).toBe(false)
  })
})

describe('http-tools before an answer', () => {
  it('prepares a call for its card without sending it', async () => {
    const { tools, deps } = setup()
    const set = (await tools)!
    const preview = await set.definitions.get('http_request')!.preview!(
      { method: 'POST', url: 'https://api.example.com/items' },
      new AbortController().signal,
      'p1'
    )
    expect(preview).toMatchObject({ kind: 'http-request' })
    expect(deps.prepare).toHaveBeenCalledTimes(1)
    // a denied call never runs: nothing is sent until execute
    expect(deps.run).not.toHaveBeenCalled()
  })

  it('is only switched on and off by its policy; the rows decide', async () => {
    const set = (await setup().tools)!
    expect(set.definitions.get('http_request')!.defaultPolicy).toBe('allow')
    const info = set.approvalInfo('http_request', {
      method: 'GET',
      url: 'https://api.example.com/',
    })
    expect(info.alwaysAllow).toBeUndefined()
  })
})
