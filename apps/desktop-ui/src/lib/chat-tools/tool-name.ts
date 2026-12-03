/** Maximum tool name length accepted by the supported provider contract. */
export const MAX_TOOL_NAME_LENGTH = 64
/** A 128-bit digest suffix leaves room for a readable tool prefix. */
const TOOL_NAME_HASH_BYTES = 16
const UNSAFE_NAME_CHARACTERS = /[^a-zA-Z0-9_-]/g

async function formatToolName(
  label: string,
  identity: string,
  namespaceSuffix = ''
): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(identity)
  )
  const suffix = Array.from(
    new Uint8Array(digest).subarray(0, TOOL_NAME_HASH_BYTES),
    (byte) => byte.toString(16).padStart(2, '0')
  ).join('')
  const prefix = label
    .replace(UNSAFE_NAME_CHARACTERS, '_')
    .slice(0, MAX_TOOL_NAME_LENGTH - suffix.length - namespaceSuffix.length - 1)
  return `${prefix}_${suffix}${namespaceSuffix}`
}

export function chatToolName(operationId: string): Promise<string> {
  return formatToolName(operationId, operationId)
}

/** The suffix keeps MCP names disjoint from legacy names, which end in hex. */
export function mcpChatToolName(
  serverId: string,
  toolName: string
): Promise<string> {
  return formatToolName(
    toolName,
    JSON.stringify(['mcp', serverId, toolName]),
    '_mcp'
  )
}
