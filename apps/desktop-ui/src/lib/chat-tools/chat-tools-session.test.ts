import { chatToolName } from './tool-name'

import { describe, expect, it, vi } from 'vitest'

import { toolContext, toolSettings } from '../../test/chat-tool-context'

import type { ChatToolDefinition, ChatToolProvider } from './chat-tool-registry'
import { createChatToolsSession } from './chat-tools-session'
import { createDebugChatToolProvider } from './debug-chat-tools'
import {
  createReplyBlocksToolProvider,
  REPLY_BLOCKS_TOOL_NAME,
} from '../reply-blocks/reply-blocks-tool'

const readNote: ChatToolDefinition = {
  name: 'read_note',
  source: { kind: 'plugin', id: 'notes' },
  annotations: { destructiveHint: false, openWorldHint: false },
  description: 'Reads a note',
  inputSchema: { type: 'object', properties: {} },
  execute: async () => 'text',
}

const notes: ChatToolProvider = { id: 'notes', tools: () => [readNote] }

const request = {
  ...toolContext('writer'),
  modelId: 'model',
  canUseTools: true,
}

const askAi = { ...toolContext(null), modelId: 'model', canUseTools: true }

describe('chat-tools-session', () => {
  it('offers reply blocks to every chat, without asking, even "Ask AI"', async () => {
    const session = createChatToolsSession({
      getMaxStepCount: () => 3,
      providers: () => [createReplyBlocksToolProvider()],
    })

    const tools = await session.toolsFor(askAi)

    expect(Object.keys(tools!.tools!.tools)).toEqual([REPLY_BLOCKS_TOOL_NAME])
    expect(tools!.tools!.instructions).toContain(REPLY_BLOCKS_TOOL_NAME)
    const decide = tools!.tools!.toolApproval as (options: unknown) => unknown
    expect(
      decide({
        toolCall: { toolName: REPLY_BLOCKS_TOOL_NAME, input: { blocks: [] } },
      })
    ).toBe('approved')
  })

  it('gives a turn the tools of its profile and the step limit of the settings', async () => {
    const session = createChatToolsSession({
      providers: () => [notes],
      getMaxStepCount: () => 3,
    })

    const tools = await session.toolsFor(request)

    expect(Object.keys(tools!.tools!.tools)).toEqual(['read_note'])
    expect(tools!.maxStepCount).toBe(3)
  })

  it('refuses a file change whose required preview failed', async () => {
    const session = createChatToolsSession({
      providers: () => [
        {
          id: 'file-test',
          tools: () => [
            {
              ...readNote,
              requiresPreviewForApproval: true,
              preview: async () => {
                throw new Error('File was unavailable')
              },
            },
          ],
        },
      ],
      getMaxStepCount: () => 3,
    })
    const tools = (await session.toolsFor(request))!
    expect(
      await tools.requestApproval(
        {
          approvalId: 'a1',
          toolCallId: 'c1',
          toolName: 'read_note',
          input: {},
          approvalKey: 'read_note',
        },
        new AbortController().signal
      )
    ).toBe('deny')
    expect(session.pendingApprovals.value).toEqual([])
  })

  it('gives none to a model without tools or a chat without settings', async () => {
    const session = createChatToolsSession({
      providers: () => [notes],
      getMaxStepCount: () => 3,
    })

    expect(
      await session.toolsFor({ ...request, canUseTools: false })
    ).toBeUndefined()
    // "Ask AI" gets no plugin tools
    expect(await session.toolsFor(askAi)).toBeUndefined()
  })

  it('adds the debug tools when asked', async () => {
    const session = createChatToolsSession({
      getMaxStepCount: () => 3,
      providers: () => [createDebugChatToolProvider()],
    })

    const tools = await session.toolsFor(askAi)

    expect(Object.keys(tools!.tools!.tools)).toEqual([
      await chatToolName('get_current_time'),
    ])
  })

  it('forgets the permissions of a conversation and refuses what waits', async () => {
    const session = createChatToolsSession({
      providers: () => [notes],
      getMaxStepCount: () => 3,
    })
    const tools = (await session.toolsFor(request))!
    tools.policy.answer('read_note', 'allow-session')
    expect(tools.policy.decide('read_note', 'ask')).toBe('approved')

    session.resetPermissions()
    expect(tools.policy.decide('read_note', 'ask')).toBe('user-approval')

    const waiting = tools.requestApproval(
      {
        approvalId: 'a1',
        toolCallId: 'c1',
        toolName: 'read_note',
        input: {},
        approvalKey: 'read_note',
      },
      new AbortController().signal
    )
    await vi.waitFor(() =>
      expect(session.pendingApprovals.value).toHaveLength(1)
    )
    session.dispose()
    expect(await waiting).toBe('deny')
  })

  it('shows what a call would change with its approval request', async () => {
    const preview = {
      kind: 'file-change' as const,
      path: 'workspace/a.md',
      before: null,
      after: 'New',
    }
    const session = createChatToolsSession({
      getMaxStepCount: () => 3,
      providers: () => [
        {
          id: 'files',
          tools: () => [{ ...readNote, preview: async () => preview }],
        },
      ],
    })
    const tools = (await session.toolsFor(request))!

    void tools.requestApproval(
      {
        approvalId: 'a1',
        toolCallId: 'c1',
        toolName: 'read_note',
        input: {},
        approvalKey: 'read_note',
      },
      new AbortController().signal
    )
    await vi.waitFor(() =>
      expect(session.pendingApprovals.value[0]?.preview).toEqual(preview)
    )
    session.dispose()
  })
  it('asks nothing about a call whose preview refused it, when the tool says so', async () => {
    const refusing = (skips: boolean): ChatToolDefinition => ({
      ...readNote,
      preview: async () => {
        throw new Error('refused')
      },
      ...(skips ? { skipsApprovalOnPreviewError: true } : {}),
    })
    for (const skips of [true, false]) {
      const session = createChatToolsSession({
        getMaxStepCount: () => 3,
        providers: () => [{ id: 'notes', tools: () => [refusing(skips)] }],
      })
      const tools = (await session.toolsFor(request))!
      const decision = tools.requestApproval(
        {
          approvalId: 'a1',
          toolCallId: 'c1',
          toolName: 'read_note',
          input: {},
          approvalKey: 'read_note',
        },
        new AbortController().signal
      )
      if (skips) {
        // its execution reports the refusal; nothing waits for the user
        expect(await decision).toBe('allow-once')
        expect(session.pendingApprovals.value).toHaveLength(0)
      } else {
        await vi.waitFor(() =>
          expect(session.pendingApprovals.value).toHaveLength(1)
        )
        session.dispose()
        expect(await decision).toBe('deny')
      }
    }
  })
})

describe('chat-tools-session reserve', () => {
  it('knows without the providers whether a turn may get tools', () => {
    const session = createChatToolsSession({
      providers: () => [],
      getMaxStepCount: () => 3,
    })
    expect(session.mayOfferTools(request)).toBe(true)
    expect(session.mayOfferTools({ ...request, canUseTools: false })).toBe(
      false
    )
    // reply blocks are offered to every chat
    expect(session.mayOfferTools({ canUseTools: true })).toBe(true)
  })
})

describe('chat-tools-session permissions', () => {
  it('keeps the permissions of a chat and gives them back', async () => {
    const onPermissionsChange = vi.fn()
    const session = createChatToolsSession({
      providers: () => [notes],
      getMaxStepCount: () => 3,
      onPermissionsChange,
    })
    const tools = (await session.toolsFor(request))!
    tools.policy.answer('read_note', 'allow-session')
    expect(onPermissionsChange).toHaveBeenLastCalledWith({
      allowed: ['read_note'],
      leakAllowed: [],
    })
    const saved = session.exportPermissions()
    session.resetPermissions()
    expect(tools.policy.decide('read_note', 'ask')).toBe('user-approval')
    session.restorePermissions(saved)
    expect(tools.policy.decide('read_note', 'ask')).toBe('approved')
  })

  it('saves "always allow" before the call runs', async () => {
    const alwaysAllow = vi.fn(async () => {})
    const session = createChatToolsSession({
      providers: () => [notes],
      getMaxStepCount: () => 3,
      alwaysAllow,
    })
    const tools = (await session.toolsFor(request))!
    const target = {
      kind: 'tool' as const,
      source: readNote.source,
      toolName: 'read_note',
    }
    const answer = tools.requestApproval(
      {
        approvalId: 'a1',
        toolCallId: 'c1',
        toolName: 'read_note',
        input: {},
        approvalKey: 'read_note',
        alwaysAllow: [target],
      },
      new AbortController().signal
    )
    await vi.waitFor(() =>
      expect(session.pendingApprovals.value[0]?.alwaysAllow).toEqual([target])
    )
    session.answerApproval('a1', 'allow-always')
    expect(await answer).toBe('allow-always')
    expect(session.exportPermissions().allowed).toEqual([])
    expect(alwaysAllow).toHaveBeenCalledWith([target])
  })

  it('asks before a call could take personal data somewhere new and offers leakTarget alwaysAllow', async () => {
    const send: ChatToolDefinition = {
      ...readNote,
      name: 'send',
      defaultPolicy: 'allow',
      annotations: { openWorldHint: true },
    }
    const session = createChatToolsSession({
      providers: () => [{ id: 'notes', tools: () => [send] }],
      getMaxStepCount: () => 3,
    })
    const tools = (await session.toolsFor({
      ...toolContext('writer', toolSettings({})),
      modelId: 'model',
      canUseTools: true,
      memoryMode: 'auto',
    }))!
    const decide = tools.tools!.toolApproval as (options: unknown) => unknown
    expect(decide({ toolCall: { toolName: 'send', input: {} } })).toBe(
      'user-approval'
    )
    const info = tools.tools!.approvalInfo('send', {})
    expect(info.leakTarget).toBe('plugin:notes:send')
    expect(info.alwaysAllow).toEqual([
      { kind: 'leakTarget', target: 'plugin:notes:send' },
    ])
    tools.policy.answer(info.approvalKey, 'allow-once', {
      leakTarget: info.leakTarget,
    })
    expect(decide({ toolCall: { toolName: 'send', input: {} } })).toBe(
      'user-approval'
    )
  })

  it('covers a static tool leak target when explicitly allowed in AiProfile.tools', async () => {
    const send: ChatToolDefinition = {
      ...readNote,
      name: 'send',
      annotations: { openWorldHint: true },
    }
    const session = createChatToolsSession({
      providers: () => [{ id: 'notes', tools: () => [send] }],
      getMaxStepCount: () => 3,
    })
    const tools = (await session.toolsFor({
      ...toolContext(
        'writer',
        toolSettings({ tools: { 'plugin:notes:send': 'allow' } })
      ),
      modelId: 'model',
      canUseTools: true,
      memoryMode: 'auto',
    }))!
    const decide = tools.tools!.toolApproval as (options: unknown) => unknown
    expect(decide({ toolCall: { toolName: 'send', input: {} } })).toBe(
      'approved'
    )
  })

  it('omits HTTP alwaysAllow when prepare preview fails and refines origin/class when it succeeds', async () => {
    let previewResult:
      | {
          kind: 'http-request'
          request: {
            handle: string
            method: string
            url: string
            origin: string
            addressClass: 'private'
            isEncrypted: boolean
            headers: [string, string][]
            bodyBytes: number
            secretVariables: string[]
          }
        }
      | undefined
    const alwaysAllow = vi.fn(async () => {})
    const httpTool: ChatToolDefinition = {
      ...readNote,
      name: 'http_request',
      preview: async () => previewResult,
    }
    const session = createChatToolsSession({
      providers: () => [{ id: 'http', tools: () => [httpTool] }],
      getMaxStepCount: () => 3,
      alwaysAllow,
    })
    const tools = (await session.toolsFor({
      ...toolContext('writer', toolSettings({})),
      modelId: 'model',
      canUseTools: true,
    }))!
    const initialTarget = {
      kind: 'httpOrigin' as const,
      approval: {
        origin: 'http://nas.local',
        addressClass: 'public' as const,
        access: 'read' as const,
      },
    }

    // Without preview: alwaysAllow is stripped
    previewResult = undefined
    const withoutPreview = tools.requestApproval(
      {
        approvalId: 'a1',
        toolCallId: 'c1',
        toolName: 'http_request',
        input: { method: 'GET', url: 'http://nas.local/api' },
        approvalKey: 'http_request:http://nas.local',
        alwaysAllow: [initialTarget],
      },
      new AbortController().signal
    )
    await vi.waitFor(() =>
      expect(session.pendingApprovals.value).toHaveLength(1)
    )
    expect(session.pendingApprovals.value[0]?.alwaysAllow).toBeUndefined()
    session.answerApproval('a1', 'allow-once')
    await withoutPreview

    // With preview: origin and addressClass are refined from Rust's prepared info
    previewResult = {
      kind: 'http-request',
      request: {
        handle: 'h1',
        method: 'GET',
        url: 'http://nas.local/api',
        origin: 'http://nas.local',
        addressClass: 'private',
        isEncrypted: false,
        headers: [],
        bodyBytes: 0,
        secretVariables: [],
      },
    }
    const withPreview = tools.requestApproval(
      {
        approvalId: 'a2',
        toolCallId: 'c2',
        toolName: 'http_request',
        input: { method: 'GET', url: 'http://nas.local/api' },
        approvalKey: 'http_request:http://nas.local',
        alwaysAllow: [initialTarget],
      },
      new AbortController().signal
    )
    await vi.waitFor(() =>
      expect(session.pendingApprovals.value).toHaveLength(1)
    )
    expect(session.pendingApprovals.value[0]?.alwaysAllow).toEqual([
      {
        kind: 'httpOrigin',
        approval: {
          origin: 'http://nas.local',
          addressClass: 'private',
          access: 'read',
        },
      },
    ])
    session.answerApproval('a2', 'allow-always')
    await withPreview
    expect(alwaysAllow).toHaveBeenCalledWith([
      {
        kind: 'httpOrigin',
        approval: {
          origin: 'http://nas.local',
          addressClass: 'private',
          access: 'read',
        },
      },
    ])
  })

  it('does not ask about the leak target of a call allowed for the chat', async () => {
    const send: ChatToolDefinition = {
      ...readNote,
      name: 'send',
      annotations: { openWorldHint: true },
    }
    const session = createChatToolsSession({
      providers: () => [{ id: 'notes', tools: () => [send] }],
      getMaxStepCount: () => 3,
    })
    const tools = (await session.toolsFor({
      ...toolContext('writer', toolSettings({})),
      modelId: 'model',
      canUseTools: true,
      memoryMode: 'auto',
    }))!
    const info = tools.tools!.approvalInfo('send', {})
    expect(info.leakTarget).toBeUndefined()
    expect(info.coveredLeakTarget).toBe('plugin:notes:send')
    expect(info.alwaysAllow).toEqual([
      { kind: 'tool', source: send.source, toolName: 'send' },
    ])
    tools.policy.answer(info.approvalKey, 'allow-session', {
      coveredLeakTarget: info.coveredLeakTarget,
    })
    expect(tools.policy.isLeakAllowed('plugin:notes:send')).toBe(true)
  })

  it('asks before the memory changes after untrusted content', async () => {
    const remember: ChatToolDefinition = {
      ...readNote,
      name: 'remember',
      source: { kind: 'core', id: 'memory' },
      defaultPolicy: 'allow',
      asksAfterUntrustedContent: true,
    }
    const page: ChatToolDefinition = {
      ...readNote,
      name: 'page',
      givesUntrustedContent: true,
    }
    const session = createChatToolsSession({
      providers: () => [{ id: 'notes', tools: () => [remember, page] }],
      getMaxStepCount: () => 3,
    })
    const turn = async (previous: { toolName: string; output: string }[]) =>
      (await session.toolsFor({
        ...toolContext(
          'writer',
          toolSettings({ tools: { 'plugin:notes:page': 'allow' } })
        ),
        modelId: 'model',
        canUseTools: true,
        memoryMode: 'off',
        previousToolResults: previous,
      }))!
    const call = { toolCall: { toolName: 'remember', input: {} } }
    const first = await turn([])
    const decide = first.tools!.toolApproval as (options: unknown) => unknown
    expect(decide(call)).toBe('approved')
    // a reopened chat whose history read a page
    const second = await turn([{ toolName: 'page', output: 'text' }])
    const decideAgain = second.tools!.toolApproval as (
      options: unknown
    ) => unknown
    expect(decideAgain(call)).toBe('user-approval')
    const info = second.tools!.approvalInfo('remember', {})
    expect(info.isAfterUntrustedContent).toBe(true)
    expect(info.alwaysAllow).toBeUndefined()
    second.policy.answer(info.approvalKey, 'allow-session')
    expect(decideAgain(call)).toBe('approved')
  })
})
