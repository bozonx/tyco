import { describe, expect, it } from 'vitest'

import { pluginChatToolName } from './plugin-chat-tools'
import {
  chatToolName,
  MAX_TOOL_NAME_LENGTH,
  mcpChatToolName,
} from './tool-name'

describe('mcpChatToolName', () => {
  it('keeps the model name stable for a server ID and original tool name', async () => {
    expect(await mcpChatToolName('server-1', 'lookup')).toBe(
      'lookup_eac338b23f29159cc2f89eef65405a37_mcp'
    )
  })

  it('distinguishes pairs that would be ambiguous with a delimiter', async () => {
    const toolName = 'b__'.repeat(MAX_TOOL_NAME_LENGTH)
    const names = await Promise.all([
      mcpChatToolName('a__b', toolName),
      mcpChatToolName('a', `b__${toolName}`),
      mcpChatToolName('a', toolName),
    ])
    expect(new Set(names).size).toBe(names.length)
  })

  it('distinguishes original names with the same sanitized or truncated label', async () => {
    const longName = 'read-'.repeat(MAX_TOOL_NAME_LENGTH)
    const names = await Promise.all(
      ['read:файл/a', 'read:файл.a', longName, `${longName}next`].map((name) =>
        mcpChatToolName('server-1', name)
      )
    )

    expect(new Set(names).size).toBe(names.length)
    for (const name of names) {
      expect(name).toMatch(/^[a-zA-Z0-9_-]{1,64}$/)
    }
    expect(names[2]).toHaveLength(MAX_TOOL_NAME_LENGTH)
    expect(names[3]).toHaveLength(MAX_TOOL_NAME_LENGTH)
  })

  it('uses a namespace disjoint from command and plugin names', async () => {
    const [mcp, command, plugin] = await Promise.all([
      mcpChatToolName('mcp_tools', 'mcp_tools__lookup'),
      chatToolName('mcp_tools__lookup'),
      pluginChatToolName('mcp_tools', 'lookup'),
    ])

    expect(mcp).toMatch(/_mcp$/)
    expect(mcp).not.toBe(command)
    expect(mcp).not.toBe(plugin)
    expect(command).toBe('mcp_tools__lookup_ce84440cf9139500fc11a7b0c0e863e3')
    expect(plugin).toBe(command)
    expect(await chatToolName('get_current_time')).toBe(
      'get_current_time_0bbebf6e464f6dd5a48b7b28d0943275'
    )
  })
})
