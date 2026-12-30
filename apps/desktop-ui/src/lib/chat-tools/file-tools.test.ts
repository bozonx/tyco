import { toolContext, toolSettings } from '../../test/chat-tool-context'
import type { AiFileRoot, ProfileToolSettings } from '@tyco/shared'
import { describe, expect, it, vi } from 'vitest'

import { createChatToolPolicy } from './chat-tool-policy'
import {
  createChatToolRegistry,
  type ChatToolContext,
  type ChatToolDefinition,
} from './chat-tool-registry'
import {
  createFileToolProvider,
  fileRootOf,
  stricterAccess,
  type FileToolsDependencies,
} from './file-tools'
import { isDestructiveTool } from './tool-catalog'

const roots: AiFileRoot[] = [
  { path: 'workspace', read: 'allow', write: 'allow', delete: 'allow' },
  {
    path: 'projects/book',
    name: 'Book',
    description: 'The novel',
    read: 'allow',
    write: 'ask',
    delete: 'ask',
  },
  {
    path: 'projects/notes',
    name: 'Notes',
    read: 'ask',
    write: 'deny',
    delete: 'deny',
  },
  {
    path: 'projects/site',
    name: 'Site',
    read: 'allow',
    write: 'allow',
    delete: 'ask',
  },
]

const SCOPE = {
  context: { kind: 'profile' as const, profileId: 'writer' },
  attachments: [],
}

const settings = (isEnabled = true): ProfileToolSettings =>
  toolSettings(
    isEnabled ? {} : { sources: { 'core:files': { isEnabled: false } } }
  )

function setup(overrides: Partial<FileToolsDependencies> = {}) {
  const deps = {
    listRoots: vi.fn<FileToolsDependencies['listRoots']>(async () => roots),
    run: vi.fn<FileToolsDependencies['run']>(),
    preview: vi.fn<FileToolsDependencies['preview']>(),
    readDocumentText: vi.fn<FileToolsDependencies['readDocumentText']>(
      async () => 'page one\npage two\n'
    ),
    warn: vi.fn(),
  }
  Object.assign(deps, overrides)
  return { deps, provider: createFileToolProvider(deps) }
}

const context = (
  profileSettings: ProfileToolSettings | undefined = settings(),
  profileId: string | null = 'writer'
): ChatToolContext => ({
  ...toolContext(profileId, profileSettings),
  modelId: 'model',
})

async function toolsOf(
  provider: ReturnType<typeof setup>['provider'],
  ctx = context()
) {
  const tools = await provider.tools(ctx)
  return new Map(tools.map((tool) => [tool.name, tool]))
}

const execute = (tool: ChatToolDefinition | undefined, input: unknown) =>
  tool!.execute(input, {
    signal: new AbortController().signal,
    toolCallId: 'c1',
    outputLimitCharacters: 20_000,
  })

describe('file-tools', () => {
  it('resolves project-relative paths before checking permissions and invoking Rust', async () => {
    const { provider, deps } = setup({ getProjectId: () => 'book' })
    deps.run.mockImplementation(async (_, request) => {
      if (request.operation === 'listDir')
        return {
          operation: 'listDir',
          path: request.path ?? '',
          entries: [],
          isTruncated: false,
        }
      throw new Error('Unexpected file tool request')
    })
    const tools = await toolsOf(provider)
    expect(tools.get('write_file')?.accessFor?.({ path: 'chapter.md' })).toBe(
      'ask'
    )
    expect(
      tools
        .get('write_file')
        ?.accessFor?.({ path: 'projects/notes/chapter.md' })
    ).toBe('deny')
    await execute(tools.get('list_files'), {})
    expect(deps.run).toHaveBeenLastCalledWith(
      SCOPE,
      expect.objectContaining({ path: 'projects/book' })
    )
    await execute(tools.get('list_files'), { path: './chapters' })
    expect(deps.run).toHaveBeenLastCalledWith(
      SCOPE,
      expect.objectContaining({ path: 'projects/book/./chapters' })
    )
    await execute(tools.get('list_files'), { path: 'workspace' })
    expect(deps.run).toHaveBeenLastCalledWith(
      SCOPE,
      expect.objectContaining({ path: 'workspace' })
    )
  })

  it('finds the root of a path and the stricter of two modes', () => {
    expect(fileRootOf(roots, 'projects/book/ch1.md')?.path).toBe(
      'projects/book'
    )
    expect(fileRootOf(roots, './workspace\\a.md')?.path).toBe('workspace')
    expect(fileRootOf(roots, 'projects/other/a.md')).toBeUndefined()
    expect(fileRootOf(roots, 'elsewhere')).toBeUndefined()
    expect(stricterAccess('allow', 'ask')).toBe('ask')
    expect(stricterAccess('ask', 'deny', 'allow')).toBe('deny')
    expect(stricterAccess()).toBe('allow')
  })

  it('offers nothing to "Ask AI"; a profile has no switch for its files', async () => {
    const { provider, deps } = setup()
    expect(await provider.tools(context(settings(), null))).toEqual([])
    expect(deps.listRoots).not.toHaveBeenCalled()
    expect(
      (await provider.tools(context(settings(false)))).length
    ).toBeGreaterThan(0)
  })

  it('offers only reading the attachments without the files group', async () => {
    const attachments = [{ name: 'a.md', id: 'a'.repeat(64) }]
    const { provider, deps } = setup({
      listRoots: vi.fn(async () => [
        {
          path: 'attachments',
          read: 'allow' as const,
          write: 'deny' as const,
          delete: 'deny' as const,
        },
      ]),
    })
    const tools = await provider.tools({
      ...context(undefined, null),
      attachedFiles: attachments,
    })
    expect(tools.map((tool) => tool.name)).toEqual([
      'list_files',
      'read_file',
      'search_files',
    ])
    expect(tools.every((tool) => tool.source.id === 'attachments')).toBe(true)
    expect(tools[1].accessFor!({ path: 'attachments/a.md' })).toBe('allow')
    expect(deps.listRoots).toHaveBeenCalledWith({
      context: { kind: 'askAi' },
      attachments,
    })
  })

  it('offers nothing when the roots cannot be read', async () => {
    const { provider, deps } = setup({
      listRoots: vi.fn(async () => {
        throw new Error('The file tools are off')
      }),
    })
    expect(await provider.tools(context())).toEqual([])
    expect(deps.warn).toHaveBeenCalledOnce()
  })

  it('decides each call by its root and the group', async () => {
    const { provider } = setup()
    const tools = await toolsOf(provider)
    const access = (name: string, input: unknown) =>
      tools.get(name)!.accessFor!(input)

    expect(access('read_file', { path: 'workspace/a.md' })).toBe('allow')
    expect(access('write_file', { path: 'projects/book/a.md' })).toBe('ask')
    expect(access('write_file', { path: 'projects/notes/a.md' })).toBe('deny')
    expect(access('read_file', { path: 'projects/notes/a.md' })).toBe('ask')
    // a search of everything reads every root
    expect(access('search_files', { query: 'x' })).toBe('ask')
    expect(access('list_files', {})).toBe('ask')
    expect(
      access('move_path', { from: 'workspace/a', to: 'projects/book/a' })
    ).toBe('ask')
    // moving a file away deletes it where it was, even where writing is free
    expect(
      access('move_path', { from: 'projects/site/a', to: 'workspace/a' })
    ).toBe('ask')
    // left for Rust to refuse with a reason
    expect(access('read_file', { path: 'nowhere/a.md' })).toBe('allow')
    // deleting follows its own permission
    expect(access('delete_path', { path: 'workspace/a.md' })).toBe('ask')
    expect(access('delete_path', { path: 'projects/site/a.md' })).toBe('ask')
    expect(access('write_file', { path: 'projects/site/a.md' })).toBe('allow')
    expect(isDestructiveTool(tools.get('delete_path')!.annotations)).toBe(true)
    expect(tools.get('write_file')!.annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: false,
      openWorldHint: false,
    })
    expect(tools.get('read_file')!.defaultPolicy).toBe('allow')
  })

  it('raises the project permission on "always allow"', async () => {
    const { provider } = setup()
    const tools = await toolsOf(provider)
    const target = (name: string, input: unknown) =>
      tools.get(name)!.alwaysAllowTarget!(input)

    expect(target('write_file', { path: 'projects/book/a.md' })).toEqual({
      kind: 'project',
      projectId: 'book',
      operations: ['write'],
    })
    // writing asks there too, so both are raised
    expect(target('delete_path', { path: 'projects/book/a.md' })).toEqual({
      kind: 'project',
      projectId: 'book',
      operations: ['write', 'delete'],
    })
    expect(target('delete_path', { path: 'projects/site/a.md' })).toEqual({
      kind: 'project',
      projectId: 'site',
      operations: ['delete'],
    })
    expect(target('read_file', { path: 'projects/book/a.md' })).toBeUndefined()
    expect(
      target('move_path', { from: 'projects/book/a', to: 'projects/site/a' })
    ).toBeUndefined()
    expect(
      target('move_path', { from: 'projects/site/a', to: 'projects/site/b' })
    ).toEqual({ kind: 'project', projectId: 'site', operations: ['delete'] })
  })

  it('leaves the file tools to the project permissions, not the profile', async () => {
    const { provider } = setup()
    const registry = createChatToolRegistry({
      providers: () => [provider],
      policy: createChatToolPolicy({ canAsk: true }),
    })
    // a state of a single file tool in the profile settings does nothing
    const set = await registry.resolve(
      context(toolSettings({ tools: { 'core:files:read_file': 'ask' } }))
    )
    const decide = (toolName: string, input: unknown) =>
      (set!.toolApproval as (options: unknown) => unknown)({
        toolCall: { toolName, input },
      })
    expect(decide('read_file', { path: 'workspace/a.md' })).toBe('approved')
    // "always allow" raises the project only
    expect(
      set!.approvalInfo('write_file', { path: 'projects/book/a.md' })
        .alwaysAllow
    ).toEqual([{ kind: 'project', projectId: 'book', operations: ['write'] }])
  })

  it('remembers "allow in this session" per root', async () => {
    const { provider } = setup()
    const tools = await toolsOf(provider)
    const scope = (name: string, input: unknown) =>
      tools.get(name)!.approvalScope!(input)

    expect(scope('write_file', { path: 'projects/book/a.md' })).toBe(
      'projects/book'
    )
    expect(scope('write_file', { path: 'projects/book/b/c.md' })).toBe(
      'projects/book'
    )
    expect(scope('search_files', {})).toBe('*')
    expect(
      scope('move_path', { from: 'workspace/a', to: 'projects/book/a' })
    ).toBe('workspace>projects/book')
  })

  it('counts what files contain as untrusted content', async () => {
    const tools = await toolsOf(setup().provider)
    const untrusted = [...tools.values()]
      .filter((tool) => tool.givesUntrustedContent)
      .map((tool) => tool.name)
    expect(untrusted).toEqual(['read_file', 'search_files'])
  })

  it('runs a call in Rust and tells the model what it did', async () => {
    const { provider, deps } = setup()
    deps.run.mockResolvedValue({
      operation: 'readFile',
      path: 'workspace/a.md',
      content: 'one\n',
      startLine: 1,
      endLine: 1,
      totalLines: 3,
      nextOffset: 2,
    })
    const tools = await toolsOf(provider)

    const output = await execute(tools.get('read_file'), {
      path: 'workspace/a.md',
      limit: 1,
    })

    expect(deps.run).toHaveBeenCalledWith(SCOPE, {
      operation: 'readFile',
      path: 'workspace/a.md',
      limit: 1,
      maxCharacters: 9_900,
    })
    expect(output).toBe(
      'one\n\n\n[Lines 1-1 of 3 of workspace/a.md. Call read_file with offset 2 for more.]'
    )
  })

  it('reads the text of a document and pages it', async () => {
    const { provider, deps } = setup()
    deps.run.mockResolvedValue({
      operation: 'readDocument',
      path: 'workspace/r.pdf',
      mediaType: 'application/pdf',
    })
    const tools = await toolsOf(provider)

    const output = await execute(tools.get('read_file'), {
      path: 'workspace/r.pdf',
      offset: 2,
    })

    expect(deps.readDocumentText).toHaveBeenCalledWith(
      SCOPE,
      'workspace/r.pdf',
      'application/pdf'
    )
    expect(output).toBe('page two\n\n\n[Lines 2-2 of 2 of workspace/r.pdf.]')
  })

  it('forwards a partial-line cursor to Rust', async () => {
    const { provider, deps } = setup()
    deps.run.mockResolvedValue({
      operation: 'readFile',
      path: 'workspace/a.md',
      content: 'def',
      startLine: 1,
      endLine: 1,
      totalLines: 1,
    })
    const tools = await toolsOf(provider)
    await execute(tools.get('read_file'), {
      path: 'workspace/a.md',
      offset: 1,
      characterOffset: 3,
    })
    expect(deps.run).toHaveBeenCalledWith(
      SCOPE,
      expect.objectContaining({ characterOffset: 3 })
    )
  })

  it('continues within a document line using Unicode characters', async () => {
    const { provider, deps } = setup()
    deps.run.mockResolvedValue({
      operation: 'readDocument',
      path: 'workspace/r.pdf',
      mediaType: 'application/pdf',
    })
    deps.readDocumentText.mockResolvedValue('😀é文xyz')
    const tools = await toolsOf(provider)
    expect(
      await execute(tools.get('read_file'), {
        path: 'workspace/r.pdf',
        characterOffset: 3,
      })
    ).toBe('xyz')
  })

  it('keeps the continuation note within the output budget for emoji', async () => {
    const { provider, deps } = setup()
    deps.run.mockResolvedValue({
      operation: 'readDocument',
      path: 'workspace/r.pdf',
      mediaType: 'application/pdf',
    })
    deps.readDocumentText.mockResolvedValue('😀'.repeat(20_000))
    const tools = await toolsOf(provider)
    const output = await execute(tools.get('read_file'), {
      path: 'workspace/r.pdf',
    })
    if (typeof output !== 'string') throw new Error('Expected text output')
    expect(output.length).toBeLessThanOrEqual(20_000)
    expect(output).toContain('offset 1 and characterOffset 9900 for more.')
  })

  it('previews a write or an edit, nothing else', async () => {
    const { provider, deps } = setup()
    deps.preview.mockResolvedValue({
      path: 'workspace/a.md',
      before: 'old',
      after: 'new',
    })
    const tools = await toolsOf(provider)

    expect(
      await tools.get('edit_file')!.preview!(
        { path: 'workspace/a.md', oldText: 'old', newText: 'new' },
        new AbortController().signal
      )
    ).toEqual({
      kind: 'file-change',
      path: 'workspace/a.md',
      before: 'old',
      after: 'new',
    })
    expect(deps.preview).toHaveBeenCalledWith(SCOPE, {
      operation: 'editFile',
      path: 'workspace/a.md',
      edits: [{ oldText: 'old', newText: 'new' }],
    })
    expect(tools.get('delete_path')!.preview).toBeUndefined()
    expect(tools.get('read_file')!.preview).toBeUndefined()
  })

  it('sends several edits to one file in one call', async () => {
    const { provider, deps } = setup()
    deps.run.mockResolvedValue({
      operation: 'editFile',
      path: 'workspace/a.md',
      replacementCount: 3,
      version: 'v2',
    })
    const tools = await toolsOf(provider)
    expect(
      await execute(tools.get('edit_file'), {
        path: 'workspace/a.md',
        edits: [
          { oldText: 'a', newText: 'b' },
          { oldText: 'c', newText: 'd', replaceAll: true },
        ],
      })
    ).toBe('Edited workspace/a.md: 3 replacements.')
    expect(deps.run).toHaveBeenCalledWith(SCOPE, {
      operation: 'editFile',
      path: 'workspace/a.md',
      edits: [
        { oldText: 'a', newText: 'b' },
        { oldText: 'c', newText: 'd', replaceAll: true },
      ],
    })
  })

  it('names the version the conversation read in a later change', async () => {
    let chatId = 'chat-1'
    const { provider, deps } = setup({ getConversationId: () => chatId })
    const tools = await toolsOf(provider)
    deps.run.mockResolvedValueOnce({
      operation: 'readFile',
      path: 'workspace/notes/a.md',
      content: 'old',
      startLine: 1,
      endLine: 1,
      totalLines: 1,
      version: 'v1',
    })
    await execute(tools.get('read_file'), { path: './workspace//notes/a.md' })

    const edit = {
      path: 'workspace/notes/a.md',
      oldText: 'old',
      newText: 'new',
    }
    deps.run.mockResolvedValueOnce({
      operation: 'editFile',
      path: 'workspace/notes/a.md',
      replacementCount: 1,
      version: 'v2',
    })
    await execute(tools.get('edit_file'), edit)
    expect(deps.run).toHaveBeenLastCalledWith(
      SCOPE,
      expect.objectContaining({ readVersion: 'v1' })
    )

    // the version a change gave is the one named next
    deps.run.mockResolvedValueOnce({
      operation: 'editFile',
      path: 'workspace/notes/a.md',
      replacementCount: 1,
      version: 'v3',
    })
    await execute(tools.get('edit_file'), edit)
    expect(deps.run).toHaveBeenLastCalledWith(
      SCOPE,
      expect.objectContaining({ readVersion: 'v2' })
    )

    // another conversation has not read it
    chatId = 'chat-2'
    deps.run.mockResolvedValueOnce({
      operation: 'editFile',
      path: 'workspace/notes/a.md',
      replacementCount: 1,
      version: 'v4',
    })
    await execute(tools.get('edit_file'), edit)
    expect(deps.run.mock.lastCall![1]).not.toHaveProperty('readVersion')

    // a moved folder takes its versions away
    chatId = 'chat-1'
    deps.run.mockResolvedValueOnce({
      operation: 'movePath',
      from: 'workspace/notes',
      to: 'workspace/old',
    })
    await execute(tools.get('move_path'), {
      from: 'workspace/notes',
      to: 'workspace/old',
    })
    deps.run.mockResolvedValueOnce({
      operation: 'editFile',
      path: 'workspace/notes/a.md',
      replacementCount: 1,
      version: 'v5',
    })
    await execute(tools.get('edit_file'), edit)
    expect(deps.run.mock.lastCall![1]).not.toHaveProperty('readVersion')
  })

  it('tells the model the folders it reaches, through the registry', async () => {
    const { provider } = setup()
    const registry = createChatToolRegistry({
      providers: () => [provider],
      policy: createChatToolPolicy({ canAsk: true }),
    })

    const set = await registry.resolve(context())

    expect(Object.keys(set!.tools)).toEqual([
      'list_files',
      'read_file',
      'search_files',
      'write_file',
      'edit_file',
      'move_path',
      'delete_path',
    ])
    expect(set!.instructions).toContain(
      "- workspace/ — the profile's own folder"
    )
    expect(set!.instructions).toContain(
      `- projects/book/ — the user's project "Book" (The novel); reading allowed, changing asks the user first.`
    )
  })

  it('refuses a call whose folder turned to ask during the turn', async () => {
    const { deps, provider } = setup()
    const tools = await toolsOf(provider)
    const write = tools.get('write_file')
    const input = { path: 'projects/site/a.md', content: 'x' }
    expect(write!.accessFor!(input)).toBe('allow')

    deps.listRoots.mockResolvedValue(
      roots.map((root) =>
        root.path === 'projects/site' ? { ...root, write: 'ask' } : root
      )
    )
    await expect(execute(write, input)).rejects.toThrow(/changed/)
    expect(deps.run).not.toHaveBeenCalled()
    // the next call asks
    expect(write!.accessFor!(input)).toBe('ask')
  })

  describe('files that may hold secrets', () => {
    const rules = (access: 'ask' | 'allow' | 'deny') => ({
      access,
      patterns: ['.env', '*.pem'],
    })

    it('ask before every call whatever the project allows', async () => {
      const { provider } = setup({ getSensitiveFiles: () => rules('ask') })
      const tools = await toolsOf(provider)
      const read = tools.get('read_file')!
      const env = { path: 'projects/site/.env' }
      expect(read.accessFor!({ path: 'projects/site/app.js' })).toBe('allow')
      expect(read.accessFor!(env)).toBe('ask')
      expect(read.approvalNoticeKey!(env)).toBe(
        'chatTools.files.sensitiveNotice'
      )
      expect(read.approvalNoticeKey!({ path: 'projects/site/app.js' })).toBe(
        undefined
      )
      // a folder that holds one is listed freely: Rust names it only
      expect(
        tools.get('list_files')!.accessFor!({ path: 'projects/site' })
      ).toBe('allow')
      // allowed in a session one by one, never for good
      expect(read.approvalScope!(env)).toBe('projects/site/.env')
      expect(read.approvalScope!({ path: 'projects/site/key.pem' })).toBe(
        'projects/site/key.pem'
      )
      const write = tools.get('write_file')!
      const input = { path: 'projects/site/.env', content: 'A=1' }
      expect(write.accessFor!(input)).toBe('ask')
      expect(write.alwaysAllowTarget!(input)).toBeUndefined()
      // the user's own attachments are never asked about
      expect(read.accessFor!({ path: 'attachments/.env' })).toBe('allow')
    })

    it('follow the project when allowed, and leave a refusal to Rust', async () => {
      for (const access of ['allow', 'deny'] as const) {
        const { provider } = setup({ getSensitiveFiles: () => rules(access) })
        const read = (await toolsOf(provider)).get('read_file')!
        expect(read.accessFor!({ path: 'projects/site/.env' })).toBe('allow')
        expect(read.approvalNoticeKey!({ path: 'projects/site/.env' })).toBe(
          undefined
        )
      }
    })

    it('ask by default', async () => {
      const { provider } = setup()
      const read = (await toolsOf(provider)).get('read_file')!
      expect(read.accessFor!({ path: 'workspace/id_ed25519' })).toBe('ask')
    })
  })

  describe('profileFilesAccess for workspace/', () => {
    it('follows readAndCreate, write and full levels and offers alwaysAllowTarget', async () => {
      let level: 'readAndCreate' | 'write' | 'full' | undefined
      const { provider } = setup({ getProfileFilesAccess: () => level })
      const tools = await toolsOf(provider)
      const write = tools.get('write_file')!
      const edit = tools.get('edit_file')!
      const move = tools.get('move_path')!
      const del = tools.get('delete_path')!

      // Default: readAndCreate
      expect(
        write.accessFor!({
          path: 'workspace/new.md',
          content: 'a',
          createOnly: true,
        })
      ).toBe('allow')
      expect(write.accessFor!({ path: 'workspace/a.md', content: 'b' })).toBe(
        'ask'
      )
      expect(
        write.alwaysAllowTarget!({ path: 'workspace/a.md', content: 'b' })
      ).toEqual({ kind: 'profileFiles', access: 'write' })
      expect(del.accessFor!({ path: 'workspace/a.md' })).toBe('ask')
      expect(del.alwaysAllowTarget!({ path: 'workspace/a.md' })).toEqual({
        kind: 'profileFiles',
        access: 'full',
      })

      // Level: write
      level = 'write'
      expect(write.accessFor!({ path: 'workspace/a.md', content: 'b' })).toBe(
        'allow'
      )
      expect(
        edit.accessFor!({ path: 'workspace/a.md', oldText: 'a', newText: 'b' })
      ).toBe('allow')
      expect(
        move.accessFor!({ from: 'workspace/a.md', to: 'workspace/b.md' })
      ).toBe('ask')
      expect(
        move.alwaysAllowTarget!({
          from: 'workspace/a.md',
          to: 'workspace/b.md',
        })
      ).toEqual({ kind: 'profileFiles', access: 'full' })

      // Level: full
      level = 'full'
      expect(del.accessFor!({ path: 'workspace/a.md' })).toBe('allow')
      expect(del.alwaysAllowTarget!({ path: 'workspace/a.md' })).toBeUndefined()
    })
  })

  describe('project instructions', () => {
    const withInstructions: AiFileRoot[] = roots.map((root) =>
      root.path === 'projects/site'
        ? { ...root, instructionFile: 'AGENTS.md' }
        : root
    )

    const fileOf = (path: string, content: string) => ({
      operation: 'readFile' as const,
      path,
      content,
      startLine: 1,
      endLine: 1,
      totalLines: 1,
    })

    function setupProject(files: Record<string, string>) {
      const { provider, deps } = setup({
        listRoots: vi.fn(async () => withInstructions),
        getConversationId: () => 'chat-1',
      })
      deps.run.mockImplementation(async (_scope, request) => {
        if (request.operation !== 'readFile') throw new Error('unexpected')
        const content = files[request.path]
        if (content === undefined) throw new Error('not found')
        return fileOf(request.path, content)
      })
      return { provider, deps }
    }

    it('come with the first call in a folder, once', async () => {
      const { provider, deps } = setupProject({
        'projects/site/AGENTS.md': 'Use tabs.\n',
        'projects/site/src/AGENTS.md': 'Tests next to code.\n',
        'projects/site/src/app.js': 'code\n',
        'projects/site/README.md': 'readme\n',
      })
      const read = (await toolsOf(provider)).get('read_file')!

      const first = await execute(read, { path: 'projects/site/src/app.js' })
      expect(first).toBe(
        [
          'Instructions for agents of the folders this call reaches; follow them for work there:',
          '<project-instructions path="projects/site/AGENTS.md">',
          'Use tabs.',
          '</project-instructions>',
          '<project-instructions path="projects/site/src/AGENTS.md">',
          'Tests next to code.',
          '</project-instructions>',
          '',
          'code\n',
        ].join('\n')
      )
      // the top's file is known from the roots: no other name is tried there
      expect(
        deps.run.mock.calls.map(([, request]) =>
          request.operation === 'readFile' ? request.path : ''
        )
      ).not.toContain('projects/site/CLAUDE.md')

      expect(await execute(read, { path: 'projects/site/README.md' })).toBe(
        'readme\n'
      )
      expect(await execute(read, { path: 'projects/site/src/app.js' })).toBe(
        'code\n'
      )
    })

    it('count as untrusted content, whatever the call', async () => {
      const { provider, deps } = setupProject({
        'projects/site/AGENTS.md': 'Use tabs.\n',
      })
      const readFile = deps.run.getMockImplementation()!
      deps.run.mockImplementation(async (scope, request) =>
        request.operation === 'listDir'
          ? {
              operation: 'listDir',
              path: request.path ?? '',
              entries: [],
              isTruncated: false,
            }
          : readFile(scope, request)
      )
      const list = (await toolsOf(provider)).get('list_files')!
      const noteUntrustedContent = vi.fn()
      const run = (path: string) =>
        list.execute(
          { path },
          {
            signal: new AbortController().signal,
            toolCallId: 'c1',
            outputLimitCharacters: 20_000,
            noteUntrustedContent,
          }
        )
      await run('projects/site')
      expect(noteUntrustedContent).toHaveBeenCalledOnce()
      // given once, so a later listing brings nothing untrusted
      await run('projects/site')
      expect(noteUntrustedContent).toHaveBeenCalledOnce()
    })

    it('are not given with a call that failed, nor in a project without them', async () => {
      const { provider } = setupProject({
        'projects/site/AGENTS.md': 'Use tabs.\n',
        'projects/book/ch1.md': 'text\n',
      })
      const read = (await toolsOf(provider)).get('read_file')!
      await expect(
        execute(read, { path: 'projects/site/missing.md' })
      ).rejects.toThrow('not found')
      expect(await execute(read, { path: 'projects/book/ch1.md' })).toBe(
        'text\n'
      )
      const output = await execute(read, { path: 'projects/site/AGENTS.md' })
      // the file read is not given twice
      expect(output).toBe('Use tabs.\n')
    })

    it('defers all parallel changes until the model has received the instructions', async () => {
      const { provider, deps } = setupProject({
        'projects/site/AGENTS.md': 'Use tabs.\n',
        'projects/site/src/AGENTS.md': 'Keep the tests next to the code.\n',
      })
      const readFile = deps.run.getMockImplementation()!
      deps.run.mockImplementation(async (scope, request) =>
        request.operation === 'writeFile'
          ? {
              operation: 'writeFile',
              path: request.path,
              isCreated: true,
              bytes: 4,
              version: 'v1',
            }
          : readFile(scope, request)
      )
      const write = (await toolsOf(provider)).get('write_file')!
      const run = (
        toolCallId: string,
        path: string,
        seen: string[] = [],
        outputLimitCharacters = 20_000
      ) =>
        write.execute(
          { path, content: 'code', createOnly: true },
          {
            signal: new AbortController().signal,
            toolCallId,
            outputLimitCharacters,
            hasToolResult: (id) => seen.includes(id),
          }
        )

      await run('clipped', 'projects/site/src/a.js', [], 0)
      const first = await run('first', 'projects/site/src/a.js', ['clipped'])
      const parallel = await run('parallel', 'projects/site/src/b.js')
      expect(first).toContain('Keep the tests next to the code.')
      expect(first).toContain('File change deferred.')
      expect(parallel).toContain('File change deferred.')
      expect(
        deps.run.mock.calls.every(([, req]) => req.operation === 'readFile')
      ).toBe(true)

      await run('retry', 'projects/site/src/a.js', ['first', 'parallel'])
      expect(deps.run).toHaveBeenLastCalledWith(
        SCOPE,
        expect.objectContaining({
          operation: 'writeFile',
          path: 'projects/site/src/a.js',
        })
      )
    })

    it('delivers the instructions before deleting their file', async () => {
      const { provider, deps } = setupProject({
        'projects/site/AGENTS.md': 'Keep this file.\n',
      })
      const remove = (await toolsOf(provider)).get('delete_path')
      expect(
        await execute(remove, { path: 'projects/site/AGENTS.md' })
      ).toContain('Keep this file.')
      expect(
        deps.run.mock.calls.every(([, req]) => req.operation === 'readFile')
      ).toBe(true)
    })
  })

  it('disables batch and always-allow choices for sensitive files while keeping session approval', async () => {
    const provider = createFileToolProvider({
      listRoots: async () => [
        {
          path: 'workspace',
          name: 'Files',
          read: 'allow',
          write: 'allow',
          delete: 'allow',
        },
      ],
      run: async () => {
        throw new Error('unused')
      },
      preview: async () => {
        throw new Error('unused')
      },
      readDocumentText: async () => '',
    })
    const tools = await toolsOf(provider)
    const read = tools.get('read_file')!
    const policy = {} as Parameters<NonNullable<typeof read.approvalChoices>>[1]

    expect(read.approvalChoices?.({ path: 'workspace/.env' }, policy)).toEqual({
      canAllowSession: true,
      canAllowBatch: false,
      canAllowAlways: false,
    })
    expect(
      read.approvalChoices?.({ path: 'workspace/notes.md' }, policy)
    ).toEqual({
      canAllowSession: true,
      canAllowBatch: true,
      canAllowAlways: true,
    })
  })
})
