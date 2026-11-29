import { describe, expect, it } from 'vitest'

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
