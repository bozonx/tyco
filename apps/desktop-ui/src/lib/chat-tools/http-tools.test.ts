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
  it('binds secrets to an origin on session approval and allows plain HTTP with a warning', async () => {
    const { tools, policy } = setup({
      access: { internetHttps: 'allow', internetHttp: 'ask' },
      variables: [{ id: 'tok', name: 'TOKEN' }],
    })
    const set = (await tools)!
    const input = {
      method: 'GET',
      url: 'https://api.example.com/me',
      headers: { Authorization: 'Bearer {{var:TOKEN}}' },
    }
    expect(approve(set)(call(input) as never)).toBe('user-approval')
    const info = set.approvalInfo('http_request', input)
    expect(info.canAllowSession).toBeUndefined()
    expect(info.canAllowBatch).toBe(false)
    expect(info.alwaysAllow).toEqual([
      {
        kind: 'httpOrigin',
        approval: {
          origin: 'https://api.example.com',
          addressClass: 'public',
          secretVariableIds: ['tok'],
        },
      },
    ])
    expect(info.httpApproval).toEqual({
      origin: 'https://api.example.com',
      addressClass: 'public',
      secretVariableIds: ['tok'],
    })

    // allowing in this chat binds TOKEN to https://api.example.com
    policy.answer(info.approvalKey, 'allow-session', {
      httpApproval: info.httpApproval,
    })
    expect(approve(set)(call(input, 'c1b') as never)).toBe('approved')
    // another origin still asks for TOKEN
    const otherOrigin = { ...input, url: 'https://other.example.com/me' }
    expect(approve(set)(call(otherOrigin, 'c1c') as never)).toBe(
      'user-approval'
    )

    // plain HTTP with a secret is allowed to ask (not denied) with a prominent warning
    const plain = { ...input, url: 'http://api.example.com/me' }
    expect(approve(set)(call(plain, 'c2') as never)).toBe('user-approval')
    const plainInfo = set.approvalInfo('http_request', plain)
    expect(plainInfo.noticeKey).toBe('chatTools.http.noticePlainHttpSecret')
    expect(plainInfo.canAllowBatch).toBe(false)
    expect(plainInfo.canAllowSession).toBeUndefined()

    // the model is told the name only
    const description = set.definitions.get('http_request')!.description
    expect(description).toContain('TOKEN')
  })

  it('uses unified read/write HttpOriginApproval for session permissions', async () => {
    const { tools, policy } = setup()
    const set = (await tools)!
    const post = { method: 'POST', url: 'https://api.example.com/items' }
    expect(approve(set)(call(post) as never)).toBe('user-approval')
    const info = set.approvalInfo('http_request', post)
    expect(info.canAllowSession).toBeUndefined()
    expect(info.canAllowBatch).toBeUndefined()
    expect(info.alwaysAllow).toEqual([
      {
        kind: 'httpOrigin',
        approval: {
          origin: 'https://api.example.com',
          addressClass: 'public',
          access: 'write',
        },
      },
    ])
    expect(info.httpApproval).toEqual({
      origin: 'https://api.example.com',
      addressClass: 'public',
      access: 'write',
    })

    // approving write for the session covers all methods (GET, PUT, DELETE) on that origin
    policy.answer(info.approvalKey, 'allow-session', {
      httpApproval: info.httpApproval,
    })
    expect(approve(set)(call(post, 'c2') as never)).toBe('approved')
    expect(
      approve(set)(
        call(
          { method: 'DELETE', url: 'https://api.example.com/items/1' },
          'c3'
        ) as never
      )
    ).toBe('approved')
    expect(
      approve(set)(
        call(
          { method: 'GET', url: 'https://api.example.com/items' },
          'c4'
        ) as never
      )
    ).toBe('approved')
    // and automatically covers leakTarget for that origin
    policy.notePersonalData()
    expect(approve(set)(call(post, 'c5') as never)).toBe('approved')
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

  it('gives a profile command its own command secrets', async () => {
    const set = (await setup(
      {
        access: { internetHttps: 'allow' },
        variables: [{ name: 'TOKEN', origin: 'https://api.example.com' }],
      },
      {
        kind: 'profileCommand',
        profileId: 'p1',
        commandId: 'c',
        catalog: undefined,
        tools: [{ sourceKind: 'core', sourceId: 'http' }],
      }
    ).tools)!
    const definition = set.definitions.get('http_request')!
    expect(definition.description).toContain(
      'TOKEN for https://api.example.com'
    )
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
    // the next call uses the class Rust reported
    expect(
      set.approvalInfo('http_request', {
        method: 'GET',
        url: 'https://nas.example.com/',
      }).httpApproval?.addressClass
    ).toBe('private')
    expect(
      changedClassOf(
        new Error('addressClassChanged: the host resolves to loopback')
      )
    ).toBe('loopback')
  })
})

describe('http-tools approvals', () => {
  it('forgets the chat approval when the address class changes', async () => {
    const { tools, deps, policy } = setup()
    const set = (await tools)!
    const input = { method: 'GET', url: 'https://nas.example.com/' }
    const info = set.approvalInfo('http_request', input)
    policy.answer(info.approvalKey, 'allow-session', {
      httpApproval: info.httpApproval,
    })
    expect(set.isApprovedForSession?.('http_request', input)).toBe(true)
    deps.prepare.mockRejectedValueOnce(
      new Error('addressClassChanged: the host resolves to private, not public')
    )
    const tool = set.tools.http_request as unknown as {
      execute: (input: unknown, options: unknown) => Promise<unknown>
    }
    await expect(
      tool.execute(input, { toolCallId: 'z', messages: [] })
    ).rejects.toBeDefined()
    expect(set.isApprovedForSession?.('http_request', input)).toBe(false)
    expect(policy.getHttpApprovals()).toEqual([])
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

  it('is only switched on and off by its policy; the rows decide and alwaysAllow targets the origin', async () => {
    const set = (await setup().tools)!
    expect(set.definitions.get('http_request')!.defaultPolicy).toBe('allow')
    const info = set.approvalInfo('http_request', {
      method: 'GET',
      url: 'https://api.example.com/',
    })
    expect(info.alwaysAllow).toEqual([
      {
        kind: 'httpOrigin',
        approval: {
          origin: 'https://api.example.com',
          addressClass: 'public',
          access: 'read',
        },
      },
    ])
  })

  it('honors profile chatApprovals and preloads local learnedClasses when internetHttp is off', async () => {
    const { tools, policy } = setup({
      access: { internetHttp: 'off', localNetwork: 'ask' },
      variables: [{ id: 'tok', name: 'TOKEN' }],
      chatApprovals: [
        {
          origin: 'http://nas.local:8080',
          addressClass: 'private',
          access: 'write',
          secretVariableIds: ['tok'],
        },
      ],
    })
    const set = (await tools)!
    policy.noteUntrustedContent('https://other.example.com')
    const localCall = {
      method: 'POST',
      url: 'http://nas.local:8080/items',
      headers: { Authorization: 'Bearer {{var:TOKEN}}' },
    }
    // Preloaded private class avoids internetHttp: off denial, and explicit
    // origin approval skips asksAfterUntrustedContent
    expect(approve(set)(call(localCall) as never)).toBe('approved')
  })

  it('merges a broader session approval over a narrower profile approval for the same origin', async () => {
    const { tools, policy } = setup({
      access: { internetHttps: 'ask' },
      variables: [
        { id: 'tok1', name: 'TOKEN_1' },
        { id: 'tok2', name: 'TOKEN_2' },
      ],
      chatApprovals: [
        {
          origin: 'https://api.example.com',
          addressClass: 'public',
          access: 'read',
          secretVariableIds: ['tok1'],
        },
      ],
    })
    const set = (await tools)!
    const postInput = {
      method: 'POST',
      url: 'https://api.example.com/items',
      headers: { Authorization: 'Bearer {{var:TOKEN_2}}' },
    }
    expect(approve(set)(call(postInput) as never)).toBe('user-approval')
    const info = set.approvalInfo('http_request', postInput)
    policy.answer(info.approvalKey, 'allow-session', {
      httpApproval: info.httpApproval,
    })
    expect(set.isApprovedForSession?.('http_request', postInput)).toBe(true)
    expect(approve(set)(call(postInput) as never)).toBe('approved')
  })

  it('requires explicit approval for HTTP writes after untrusted content even when network row is allow', async () => {
    const { tools, policy } = setup({
      access: { internetHttps: 'allow' },
      variables: [],
    })
    const set = (await tools)!
    policy.noteUntrustedContent('https://other.example.com')
    const postInput = { method: 'POST', url: 'https://api.example.com/items' }

    expect(approve(set)(call(postInput) as never)).toBe('user-approval')
    expect(
      set.isApprovedForSession?.('http_request', postInput, {
        isAfterUntrustedContent: true,
      })
    ).toBe(false)

    const info = set.approvalInfo('http_request', postInput)
    policy.answer(info.approvalKey, 'allow-session', {
      httpApproval: info.httpApproval,
    })
    expect(
      set.isApprovedForSession?.('http_request', postInput, {
        isAfterUntrustedContent: true,
      })
    ).toBe(true)
    expect(approve(set)(call(postInput) as never)).toBe('approved')
  })
})
