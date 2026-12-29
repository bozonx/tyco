import { describe, expect, it } from 'vitest'

import { toolContext } from '../../test/chat-tool-context'
import { createChatToolPolicy } from './chat-tool-policy'
import { createChatToolRegistry } from './chat-tool-registry'
import { toolApprovalTargetKey } from './tool-catalog'
import type { HostPluginChatTool } from '../plugins/plugin-context'
import {
  createPluginChatToolProvider,
  pluginCatalogEntries,
} from './plugin-chat-tools'

const tool = (pluginId: string): HostPluginChatTool => ({
  pluginId,
  toolId: 'count',
  labelKey: 'count',
  description: 'Counts words',
  inputSchema: { type: 'object', properties: {} },
  annotations: { readOnlyHint: true, openWorldHint: false },
  capabilities: [],
  run: async () => ({ ok: true }),
})

const deps = {
  tools: () => [tool('builtin'), tool('stranger')],
  isBuiltin: (pluginId: string) => pluginId === 'builtin',
}

describe('plugin-chat-tools', () => {
  it('asks again after the plugin revision changes', async () => {
    let revision = 'first'
    const provider = createPluginChatToolProvider({
      ...deps,
      tools: () => [{ ...tool('stranger'), recipientRevision: revision }],
    })
    const key = toolApprovalTargetKey({
      source: { kind: 'plugin', id: 'stranger' },
      name: 'count',
      recipientRevision: revision,
    })
    const context = {
      ...toolContext('writer', { sources: {}, tools: { [key]: 'allow' } }),
      modelId: 'model',
    }
    const registry = createChatToolRegistry({
      providers: () => [provider],
      policy: createChatToolPolicy({ canAsk: true }),
    })
    const first = (await registry.resolve(context))!
    const [name] = first.definitions.keys()
    const decide = (set: typeof first) =>
      (set.toolApproval as (input: unknown) => unknown)({
        toolCall: { toolName: name, toolCallId: 'c1', input: {} },
      })
    expect(decide(first)).toBe('approved')
    revision = 'second'
    const updated = (await registry.resolve(context))!
    expect(decide(updated)).toBe('user-approval')
    expect(updated.approvalKey(name!, {})).not.toBe(
      first.approvalKey(name!, {})
    )
  })

  it("goes by a built-in plugin's annotations and not by a third party's", async () => {
    const tools = await createPluginChatToolProvider(deps).tools({
      profileId: 'writer',
      modelId: 'model',
      scope: { kind: 'askAi', isWebEnabled: false },
      callContext: { kind: 'askAi' },
    })
    expect(tools.map((item) => item.annotations)).toEqual([
      { readOnlyHint: true, openWorldHint: false },
      {},
    ])
    expect(
      pluginCatalogEntries(deps).map((entry) => entry.tools[0]!.annotations)
    ).toEqual([{ readOnlyHint: true, openWorldHint: false }, {}])
  })
})
