import type {
  AiFileRoot,
  HttpAccessSettings,
  ProjectAccessMode,
  SensitiveFileAccess,
  ToolState,
} from '@tyco/shared'
import { normalizeCommands, sensitiveFileRules } from '@tyco/shared'
import { describe, expect, it, vi } from 'vitest'

import fixture from '../../../../../packages/shared/fixtures/profile-command-access.json'
import { createCommand } from '../commands/command-config'
import { createFileToolProvider } from '../chat-tools/file-tools'
import {
  httpAccessSetting,
  type HttpAccessKey,
} from '../chat-tools/http-access'
import {
  HTTP_REQUEST_TOOL,
  HTTP_SOURCE,
  WEB_SOURCE,
  toolCallContextOf,
  toolStateIn,
  type ToolScope,
} from '../chat-tools/tool-catalog'
import {
  profileCommandFileRoots,
  profileCommandOperationConfigOf,
  profileCommandProfileKey,
} from './profile-command-config'

const scope: Extract<ToolScope, { kind: 'profileCommand' }> = {
  kind: 'profileCommand',
  profileId: 'work:writer',
  commandId: 'review',
  catalog: undefined,
  settings: undefined,
  extraTools: [],
}

describe('profile command access', () => {
  it('keeps the workspace in the profile reference and drops invalid tool grants', () => {
    const command = {
      ...createCommand('core.profileTask', 'review'),
      operationConfig: {
        profileId: 'writer',
        vaultId: 'work',
        prompt: 'Review',
        extraTools: [
          ...['files', 'memory', 'attachments'].map((sourceId) => ({
            sourceKind: 'core',
            sourceId,
          })),
          { sourceKind: 'core', sourceId: 'web', toolName: null },
          { sourceKind: 'core', sourceId: 'web', toolName: 'web_fetch' },
        ],
      },
    }
    for (const config of [
      command.operationConfig,
      normalizeCommands([command])[0]!.operationConfig,
    ]) {
      const parsed = profileCommandOperationConfigOf(config)
      expect(profileCommandProfileKey(parsed)).toBe(scope.profileId)
      expect(parsed.extraTools).toEqual([
        { sourceKind: 'core', sourceId: 'web', toolName: 'web_fetch' },
      ])
    }
    expect(
      profileCommandProfileKey(
        profileCommandOperationConfigOf({
          ...command.operationConfig,
          vaultId: 'bad:reference',
        })
      )
    ).toBe('')
  })

  it.each(fixture.web)(
    'checks $name with profile and catalog overrides',
    (entry) => {
      const key = `core:web:${entry.name}`
      expect(
        toolStateIn(
          {
            ...scope,
            settings: {
              sources: entry.sourceOff
                ? { 'core:web': { isEnabled: false } }
                : {},
              tools: entry.state ? { [key]: entry.state as ToolState } : {},
            },
            catalog: {
              sources: {},
              tools: entry.globalOff ? { [key]: { isEnabled: false } } : {},
            },
            extraTools: profileCommandOperationConfigOf({
              extraTools: entry.extra
                ? [{ sourceKind: 'core', sourceId: 'web' }]
                : entry.invalidExtra
                  ? [{ sourceKind: 'core', sourceId: 'web', toolName: null }]
                  : [],
            }).extraTools,
          },
          {
            source: WEB_SOURCE,
            name: entry.name,
            annotations: { openWorldHint: true },
            defaultPolicy: 'allow',
          }
        )
      ).toBe(entry.expected ? 'allow' : 'off')
    }
  )

  it.each(fixture.http)(
    'checks an HTTP call to $destination with the access $access',
    (entry) => {
      const key = 'core:http:http_request'
      const offered =
        toolStateIn(
          {
            ...scope,
            settings: {
              sources: entry.sourceOff
                ? { 'core:http': { isEnabled: false } }
                : {},
              tools: entry.state ? { [key]: entry.state as ToolState } : {},
            },
            catalog: {
              sources: {},
              tools: entry.globalOff ? { [key]: { isEnabled: false } } : {},
            },
            extraTools: entry.extra
              ? [{ sourceKind: 'core', sourceId: 'http' }]
              : [],
          },
          {
            source: HTTP_SOURCE,
            name: 'http_request',
            annotations: HTTP_REQUEST_TOOL,
            defaultPolicy: 'allow',
          }
        ) === 'allow'
      expect(offered).toBe(entry.offered)
      // a call runs only where the profile's row allows it, never with a
      // secret of the profile; Rust refuses the rest
      const access = httpAccessSetting(
        'profile',
        entry.access as HttpAccessSettings,
        entry.destination as HttpAccessKey
      )
      expect(offered && access === 'allow' && !entry.secret).toBe(
        entry.expected
      )
    }
  )

  it.each(fixture.files)(
    'exposes only non-interactive project permissions for $read/$write/$delete',
    (entry) => {
      const root = { ...entry, path: 'projects/work' } as AiFileRoot
      const roots = profileCommandFileRoots([root])
      expect(
        roots.flatMap(({ read, write, delete: deletion }) => [
          read,
          write,
          deletion,
        ])
      ).toEqual(entry.expected)
      if (entry.extra) {
        expect(
          profileCommandOperationConfigOf({
            extraTools: [{ sourceKind: 'core', sourceId: 'files' }],
          }).extraTools
        ).toEqual([])
      }
    }
  )

  const toolNames = {
    readFile: 'read_file',
    writeFile: 'write_file',
    editFile: 'edit_file',
    deletePath: 'delete_path',
    movePath: 'move_path',
  }

  async function fileTools(access: SensitiveFileAccess = 'ask') {
    const rights: ProjectAccessMode = 'allow'
    const run = vi.fn(async () => ({
      operation: 'deletePath' as const,
      path: '',
    }))
    const provider = createFileToolProvider({
      listRoots: async () => [
        { path: 'workspace', read: rights, write: rights, delete: rights },
      ],
      run,
      preview: async () => ({ path: '', before: null, after: '' }),
      readDocumentText: async () => '',
      getSensitiveFiles: () => sensitiveFileRules({ access }),
    })
    const tools = await provider.tools({
      scope,
      profileId: scope.profileId,
      modelId: '',
      callContext: toolCallContextOf(scope),
    })
    return { tools, run }
  }

  it.each(fixture.profileFiles)(
    'applies profile file policy for $operation',
    async (entry) => {
      const { tools, run } = await fileTools()
      const tool = tools.find(
        (tool) =>
          tool.name === toolNames[entry.operation as keyof typeof toolNames]
      )
      const input = {
        path: 'workspace/a.txt',
        content: 'text',
        createOnly: entry.createOnly,
      }
      const result = tool?.execute(input, {
        signal: new AbortController().signal,
        toolCallId: '1',
        outputLimitCharacters: 1000,
      })
      if (entry.expected) await expect(result).resolves.toBeDefined()
      else if (result) await expect(result).rejects.toThrow('permission')
      expect(run).toHaveBeenCalledTimes(entry.expected ? 1 : 0)
    }
  )

  it.each(fixture.sensitiveFiles)(
    'checks sensitive files with $access',
    async (entry) => {
      const { tools, run } = await fileTools(
        entry.access as SensitiveFileAccess
      )
      const result = tools
        .find((tool) => tool.name === 'read_file')!
        .execute(
          { path: 'workspace/.env' },
          {
            signal: new AbortController().signal,
            toolCallId: '1',
            outputLimitCharacters: 1000,
          }
        )
      if (entry.expected) await expect(result).resolves.toBeDefined()
      else await expect(result).rejects.toThrow('permission')
      expect(run).toHaveBeenCalledTimes(entry.expected ? 1 : 0)
    }
  )
})
