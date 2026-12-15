import type {
  AiFileRoot,
  HttpAccessSettings,
  ProfileCommandFilesAccess,
  ProfileCommandProjectAccess,
  ProjectAccessMode,
  SensitiveFileAccess,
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
  COMMANDS_SOURCE,
  HTTP_REQUEST_TOOL,
  HTTP_SOURCE,
  READ_ONLY_TOOL,
  SYSTEM_SOURCE,
  WEB_READ_TOOL,
  WEB_SOURCE,
  toolCallContextOf,
  toolStateIn,
  type ToolScope,
} from '../chat-tools/tool-catalog'
import {
  effectiveProfileCommandFilesAccess,
  profileAllowedToolsToAdd,
  profileCommandFileRoots,
  profileCommandMemoryMode,
  profileCommandOperationConfigOf,
  profileCommandProfileKey,
  withProfileCommandProfile,
} from './profile-command-config'

const scope: Extract<ToolScope, { kind: 'profileCommand' }> = {
  kind: 'profileCommand',
  profileId: 'work:writer',
  commandId: 'review',
  catalog: undefined,
  tools: [],
}

describe('profile command access', () => {
  it('keeps the workspace in the profile reference and drops invalid tool grants', () => {
    const command = {
      ...createCommand('core.profileTask', 'review'),
      operationConfig: {
        profileId: 'writer',
        vaultId: 'work',
        prompt: 'Review',
        tools: [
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
      expect(parsed.tools).toEqual([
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
    'checks $name with command whitelist and catalog overrides',
    (entry) => {
      const key = `core:web:${entry.name}`
      expect(
        toolStateIn(
          {
            ...scope,
            catalog: {
              sources: {},
              tools: entry.globalOff ? { [key]: { isEnabled: false } } : {},
            },
            tools: profileCommandOperationConfigOf({
              tools: entry.granted
                ? [{ sourceKind: 'core', sourceId: 'web' }]
                : entry.invalidGranted
                  ? [{ sourceKind: 'core', sourceId: 'web', toolName: null }]
                  : [],
            }).tools,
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
            catalog: {
              sources: {},
              tools: entry.globalOff ? { [key]: { isEnabled: false } } : {},
            },
            tools: entry.granted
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
      const access = httpAccessSetting(
        'aiCommand',
        entry.access as HttpAccessSettings,
        entry.destination as HttpAccessKey
      )
      const secretOk = entry.secret !== 'otherOrigin'
      expect(offered && access === 'allow' && secretOk).toBe(entry.expected)
    }
  )

  it.each(fixture.files)(
    'exposes explicit command project permissions for $access',
    (entry) => {
      const root: AiFileRoot = {
        path: 'projects/work',
        read: 'allow',
        write: 'allow',
        delete: 'allow',
        ...(entry.profile as
          Pick<AiFileRoot, 'read' | 'write' | 'delete'> | undefined),
      }
      const projectPermissions = entry.access
        ? { work: entry.access as ProfileCommandProjectAccess }
        : undefined
      const roots = profileCommandFileRoots([root], {
        profileFilesAccess: 'none',
        projectPermissions,
      })
      expect(
        roots.flatMap(({ read, write, delete: deletion }) => [
          read,
          write,
          deletion,
        ])
      ).toEqual(entry.expected)
    }
  )

  const toolNames = {
    readFile: 'read_file',
    writeFile: 'write_file',
    editFile: 'edit_file',
    deletePath: 'delete_path',
    movePath: 'move_path',
  }

  async function fileTools(
    profileFilesAccess: ProfileCommandFilesAccess = 'readAndCreate',
    access: SensitiveFileAccess = 'ask'
  ) {
    const rights: ProjectAccessMode = 'allow'
    const run = vi.fn(async () => ({
      operation: 'deletePath' as const,
      path: '',
    }))
    const scoped: Extract<ToolScope, { kind: 'profileCommand' }> = {
      ...scope,
      profileFilesAccess,
    }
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
      scope: scoped,
      profileId: scoped.profileId,
      modelId: '',
      callContext: toolCallContextOf(scoped),
    })
    return { tools, run }
  }

  it.each(fixture.profileFiles)(
    'applies profile file policy ($access) for $operation',
    async (entry) => {
      const { tools, run } = await fileTools(
        entry.access as ProfileCommandFilesAccess
      )
      const tool = tools.find(
        (tool) =>
          tool.name === toolNames[entry.operation as keyof typeof toolNames]
      )
      const input =
        entry.operation === 'movePath'
          ? { from: 'workspace/a.txt', to: 'workspace/b.txt' }
          : {
              path: 'workspace/a.txt',
              content: 'text',
              createOnly: entry.createOnly,
            }
      const result = tool?.execute(input, {
        signal: new AbortController().signal,
        toolCallId: '1',
        outputLimitCharacters: 1000,
      })
      if (entry.expected) {
        expect(tool).toBeDefined()
        await expect(result).resolves.toBeDefined()
      } else if (result) {
        await expect(result).rejects.toThrow('permission')
      }
      expect(run).toHaveBeenCalledTimes(entry.expected ? 1 : 0)
    }
  )

  it.each(fixture.sensitiveFiles)(
    'checks sensitive files with $access',
    async (entry) => {
      const { tools, run } = await fileTools(
        'readAndCreate',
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

describe('profile command settings', () => {
  it('reads the profile files by default, as Rust does', () => {
    expect(effectiveProfileCommandFilesAccess(undefined)).toBe(
      fixture.defaultProfileFilesAccess
    )
  })

  it('keeps a valid memory mode and turns memory off with either side', () => {
    const config = { profileId: 'writer', prompt: '', tools: [] }
    expect(
      profileCommandOperationConfigOf({ ...config, memoryMode: 'off' })
        .memoryMode
    ).toBe('off')
    expect(
      profileCommandOperationConfigOf({ ...config, memoryMode: 'auto' })
    ).not.toHaveProperty('memoryMode')
    expect(profileCommandMemoryMode({}, { memoryMode: 'auto' })).toBe(
      'read-only'
    )
    expect(profileCommandMemoryMode({}, { memoryMode: 'off' })).toBe('off')
    expect(
      profileCommandMemoryMode({ memoryMode: 'off' }, { memoryMode: 'auto' })
    ).toBe('off')
  })

  it('drops file and project access when the profile changes', () => {
    const tools = [{ sourceKind: 'core', sourceId: 'web' }]
    const http = { access: { internetHttps: 'allow' } }
    expect(
      withProfileCommandProfile(
        {
          profileId: 'writer',
          vaultId: 'work',
          prompt: 'Review',
          modelId: 'fast',
          tools,
          http,
          memoryMode: 'off',
          profileFilesAccess: 'full',
          projectPermissions: { notes: 'write' },
        },
        'editor'
      )
    ).toEqual({
      profileId: 'editor',
      prompt: 'Review',
      modelId: 'fast',
      tools,
      http,
      memoryMode: 'off',
    })
    expect(
      withProfileCommandProfile({ profileId: 'writer', prompt: '' }, 'home:a')
    ).toEqual({ profileId: 'a', vaultId: 'home', prompt: '' })
  })

  it('copies only the tools the profile runs without asking', () => {
    const tools = [
      { source: WEB_SOURCE, name: 'web_search', annotations: WEB_READ_TOOL },
      { source: WEB_SOURCE, name: 'web_fetch', annotations: WEB_READ_TOOL },
      {
        source: SYSTEM_SOURCE,
        name: 'get_system_info',
        annotations: READ_ONLY_TOOL,
      },
      {
        source: HTTP_SOURCE,
        name: 'http_request',
        annotations: HTTP_REQUEST_TOOL,
      },
      { source: COMMANDS_SOURCE, name: 'translate', annotations: {} },
      { source: COMMANDS_SOURCE, name: 'shout', annotations: {} },
      { source: COMMANDS_SOURCE, name: 'review', annotations: {} },
    ]
    const profileTools = {
      sources: {},
      tools: {
        'core:web:web_fetch': 'ask' as const,
        'core:http:http_request': 'allow' as const,
        'commands:commands:translate': 'allow' as const,
        'commands:commands:review': 'allow' as const,
      },
    }
    expect(
      profileAllowedToolsToAdd(
        { tools: [{ sourceKind: 'core', sourceId: 'system' }] },
        'review',
        profileTools,
        undefined,
        tools
      )
    ).toEqual([
      { sourceKind: 'core', sourceId: 'web', toolName: 'web_search' },
      { sourceKind: 'commands', sourceId: 'commands', toolName: 'translate' },
    ])
  })
})
