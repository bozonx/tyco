import type {
  AiAttachedFile,
  AiFileTextEdit,
  AiFileChangePreview,
  AiFileRoot,
  AiFileToolOutput,
  AiFileToolRequest,
  ProfileCommandFilesAccess,
  ProfileFilesAccess,
  ProjectAccessMode,
  SensitiveFileRules,
  ToolAnnotations,
  ToolCallContext,
} from '@tyco/shared'
import { isSensitivePath, sensitiveFileRules } from '@tyco/shared'
import type { JsonSchema } from '@tyco/plugin-sdk'

import { effectiveProfileFilesAccess } from '../ai-profiles/profile-chat-approvals'
import {
  effectiveProfileCommandFilesAccess,
  profileCommandFileRoots,
  profileCommandSensitiveAccess,
  type ProfileCommandFileAccessPolicy,
} from '../profile-commands/profile-command-config'
import { isStricterAccess, stricterAccess } from './chat-tool-policy'
import { fileRootPathOf, PROFILE_FILES_ROOT } from './file-location'
import type {
  ChatToolAlwaysAllowTarget,
  ChatToolContext,
  ChatToolDefinition,
  ChatToolExecuteOptions,
  ChatToolProvider,
} from './chat-tool-registry'
import { normalizeToolOutput } from './chat-tool-output'
import {
  ATTACHMENTS_SOURCE,
  DELETE_TOOL,
  FILES_SOURCE,
  isSourceAvailable,
  isSourceEnabledInProfile,
  READ_ONLY_TOOL,
  WRITE_TOOL,
  type ToolSourceRef,
} from './tool-catalog'
import { createFileReadVersions } from './file-read-versions'
import {
  createProjectInstructions,
  type ReadInstructionText,
} from './project-instructions'
import {
  formatFileRoots,
  formatFileToolOutput,
  formatTextPage,
  PAGE_NOTE_CHARACTERS,
  pageText,
} from './file-tool-format'

/**
 * What the file tools of a conversation reach: its attachments, and the folders
 * of its profile. Rust resolves both; see `dev_docs/chat-files.md`
 */
export interface FileToolScope {
  /** Where the call comes from: a profile chat reaches its folders */
  context: ToolCallContext
  attachments: readonly AiAttachedFile[]
}

export interface FileToolsDependencies {
  listRoots: (scope: FileToolScope) => Promise<AiFileRoot[]>
  run: (
    scope: FileToolScope,
    request: AiFileToolRequest,
    preview?: AiFileChangePreview
  ) => Promise<AiFileToolOutput>
  preview: (
    scope: FileToolScope,
    request: AiFileToolRequest
  ) => Promise<AiFileChangePreview>
  /** The text of a PDF or DOCX in a root */
  readDocumentText: (
    scope: FileToolScope,
    path: string,
    mediaType: string
  ) => Promise<string>
  /**
   * The conversation the calls belong to, whose reads a write or an edit names;
   * calls without one share a key
   */
  getConversationId?: () => string | null | undefined
  getProjectId?: () => string | undefined
  /**
   * What the tools do with files that may hold secrets; the defaults when
   * absent
   */
  getSensitiveFiles?: () => SensitiveFileRules
  /**
   * How freely the profile's chat may change `workspace/`; defaults to
   * `readAndCreate`
   */
  getProfileFilesAccess?: () => ProfileFilesAccess | undefined
  warn?: (message: string) => void
}

type Input = Record<string, unknown>

const asInput = (input: unknown): Input =>
  input && typeof input === 'object' && !Array.isArray(input)
    ? (input as Input)
    : {}

const text = (value: unknown) => (typeof value === 'string' ? value : '')
const count = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined

export { stricterAccess }

/** The root a model's path is in; undefined for a path outside of them all */
export function fileRootOf(
  roots: readonly AiFileRoot[],
  path: string
): AiFileRoot | undefined {
  const rootPath = fileRootPathOf(path)
  return roots.find((root) => root.path === rootPath)
}

const isEmptyPath = (path: string) =>
  path.split(/[\\/]/).every((part) => !part || part === '.')

/**
 * Whether a path of a root names a file or folder that may hold secrets. The
 * conversation's attachments are the user's own choice and never are
 */
function isSensitiveFilePath(rules: SensitiveFileRules, path: string) {
  const rootPath = fileRootPathOf(path)
  if (!rootPath || rootPath === 'attachments') return false
  return isSensitivePath(rules.patterns, path, rootPath.split('/').length)
}

const PATH: JsonSchema = {
  type: 'string',
  description:
    'A path starting with attachments/, workspace/ or projects/<project-id>/, e.g. "workspace/notes.md"',
}

type FileAccess = 'read' | 'write' | 'delete'

const TEXT_EDIT_PROPERTIES: Record<string, JsonSchema> = {
  oldText: { type: 'string', description: 'The text to replace' },
  newText: { type: 'string', description: 'What replaces it' },
  replaceAll: {
    type: 'boolean',
    description: 'Replace every occurrence instead of exactly one',
  },
}

const textEditOf = (input: Input): AiFileTextEdit => ({
  oldText: text(input.oldText),
  newText: text(input.newText),
  ...(input.replaceAll === true ? { replaceAll: true } : {}),
})

/** The edits of a call: its list, or the one change it names itself */
const textEditsOf = (input: Input): AiFileTextEdit[] =>
  Array.isArray(input.edits)
    ? input.edits.map((edit) => textEditOf(asInput(edit)))
    : [textEditOf(input)]

interface FileToolSpec {
  name: string
  labelKey: string
  icon: string
  description: string
  inputSchema: JsonSchema
  /** Whether the tool reads, changes or deletes files */
  access: FileAccess
  /** The paths of a call, which decide its access and scope */
  paths(input: Input): string[]
  /**
   * The access each path of `paths` needs, when not `access`: a move takes its
   * file away from where it was, which is deleting it there
   */
  pathAccess?: readonly FileAccess[]
  /** @param outputLimitCharacters How much output the call may give */
  request(input: Input, outputLimitCharacters: number): AiFileToolRequest
  /** Whether the user is shown the change before deciding */
  hasPreview?: boolean
  /** Its paths name folders, not files */
  takesFolders?: boolean
  /**
   * Its output holds what files contain: a downloaded document or a cloned
   * repository may try to steer the model, so the memory asks afterwards
   */
  givesContent?: boolean
}

const ANNOTATIONS_OF: Record<FileToolSpec['access'], ToolAnnotations> = {
  read: READ_ONLY_TOOL,
  write: WRITE_TOOL,
  delete: DELETE_TOOL,
}

const PROJECT_ROOT_PREFIX = 'projects/'

// The output limiter counts UTF-16 units; one Unicode scalar may take two.
// Keep the continuation note within that budget even for non-BMP text.
const pageCharacterLimit = (outputLimitCharacters: number) =>
  Math.max(1, Math.floor((outputLimitCharacters - PAGE_NOTE_CHARACTERS) / 2))

const FILE_TOOLS: readonly FileToolSpec[] = [
  {
    name: 'list_files',
    labelKey: 'chatTools.files.listFiles',
    icon: 'mdi:folder-open-outline',
    description:
      'Lists the files and folders in a folder, hidden ones too, with the size and date of each file. Without a path it lists the folders you can reach. Folders .gitignore leaves out, and those of dependencies and caches such as node_modules, are named but not opened: list one by its path to see inside.',
    inputSchema: {
      type: 'object',
      properties: {
        path: {
          ...PATH,
          description: `${PATH.description}; empty for the top`,
        },
        depth: {
          type: 'integer',
          minimum: 1,
          maximum: 5,
          description: 'How many levels down to list; 1 by default',
        },
        pattern: {
          type: 'string',
          description: 'Only files whose name matches this glob, e.g. "*.md"',
        },
        includeIgnored: {
          type: 'boolean',
          description:
            'List the files and folders .gitignore leaves out too, e.g. build output',
        },
      },
    },
    access: 'read',
    paths: (input) => [text(input.path)],
    request: (input) => ({
      operation: 'listDir',
      path: text(input.path),
      ...(count(input.depth) ? { depth: count(input.depth) } : {}),
      ...(text(input.pattern) ? { pattern: text(input.pattern) } : {}),
      ...(input.includeIgnored === true ? { includeIgnored: true } : {}),
    }),
    takesFolders: true,
  },
  {
    name: 'read_file',
    labelKey: 'chatTools.files.readFile',
    icon: 'mdi:file-document-outline',
    description:
      'Reads a text file, a PDF or a DOCX; other formats (images, archives, programs…) cannot be opened. A long file comes in pages of lines: the output says which offset to read on from.',
    inputSchema: {
      type: 'object',
      properties: {
        path: PATH,
        offset: {
          type: 'integer',
          minimum: 1,
          description: 'The first line to read, from 1',
        },
        characterOffset: {
          type: 'integer',
          minimum: 0,
          description:
            'Unicode characters to skip in the first line, from 0; use the continuation cursor from the output',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          description: 'How many lines to read',
        },
      },
      required: ['path'],
    },
    access: 'read',
    paths: (input) => [text(input.path)],
    request: (input, outputLimitCharacters) => ({
      operation: 'readFile',
      path: text(input.path),
      ...(count(input.offset) ? { offset: count(input.offset) } : {}),
      ...(count(input.limit) ? { limit: count(input.limit) } : {}),
      ...(count(input.characterOffset)
        ? { characterOffset: count(input.characterOffset) }
        : {}),
      maxCharacters: pageCharacterLimit(outputLimitCharacters),
    }),
    givesContent: true,
  },
  {
    name: 'search_files',
    labelKey: 'chatTools.files.searchFiles',
    icon: 'mdi:file-search-outline',
    description:
      'Finds files by name and lines by their text. A lowercase query matches any case. Without a path it searches every folder you can read.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { ...PATH, description: `${PATH.description}; empty for all` },
        query: { type: 'string', description: 'Text the lines contain' },
        namePattern: {
          type: 'string',
          description: 'A glob the file names match, e.g. "*.md"',
        },
        isRegex: {
          type: 'boolean',
          description: 'Whether the query is a regular expression',
        },
      },
    },
    access: 'read',
    paths: (input) => [text(input.path)],
    request: (input) => ({
      operation: 'searchFiles',
      path: text(input.path),
      ...(text(input.query) ? { query: text(input.query) } : {}),
      ...(text(input.namePattern)
        ? { namePattern: text(input.namePattern) }
        : {}),
      ...(input.isRegex === true ? { isRegex: true } : {}),
    }),
    takesFolders: true,
    givesContent: true,
  },
  {
    name: 'write_file',
    labelKey: 'chatTools.files.writeFile',
    icon: 'mdi:file-edit-outline',
    description:
      "Creates a text file of any format (Markdown, code, JSON, CSV…), or replaces the whole content of one; read an existing file with read_file before replacing it. Folders on the way are created. Files the user asks to save go to workspace/ unless they belong to the user's work on a project. Set createOnly when creating a new file to prevent overwrites. To change part of a file, use edit_file.",
    inputSchema: {
      type: 'object',
      properties: {
        path: PATH,
        content: { type: 'string', description: 'The whole new content' },
        createOnly: {
          type: 'boolean',
          description: 'Refuse if the file already exists',
        },
      },
      required: ['path', 'content'],
    },
    access: 'write',
    paths: (input) => [text(input.path)],
    request: (input) => ({
      operation: 'writeFile',
      path: text(input.path),
      content: text(input.content),
      ...(input.createOnly === true ? { createOnly: true } : {}),
    }),
    hasPreview: true,
  },
  {
    name: 'edit_file',
    labelKey: 'chatTools.files.editFile',
    icon: 'mdi:file-replace-outline',
    description:
      'Replaces fragments of a text file read with read_file. Each oldText must be copied exactly from the file and appear in it once, unless replaceAll is set. Give one change as oldText and newText, or several changes to the file as edits: they apply in order, each to the result of the one before, all or none.',
    inputSchema: {
      type: 'object',
      properties: {
        path: PATH,
        ...TEXT_EDIT_PROPERTIES,
        edits: {
          type: 'array',
          minItems: 1,
          description: 'Several changes, instead of oldText and newText',
          items: {
            type: 'object',
            properties: TEXT_EDIT_PROPERTIES,
            required: ['oldText', 'newText'],
          },
        },
      },
      required: ['path'],
    },
    access: 'write',
    paths: (input) => [text(input.path)],
    request: (input) => ({
      operation: 'editFile',
      path: text(input.path),
      edits: textEditsOf(input),
    }),
    hasPreview: true,
  },
  {
    name: 'move_path',
    labelKey: 'chatTools.files.movePath',
    icon: 'mdi:file-move-outline',
    description:
      'Moves or renames a file or a folder. The destination must not exist; folders on the way are created.',
    inputSchema: {
      type: 'object',
      properties: { from: PATH, to: PATH },
      required: ['from', 'to'],
    },
    access: 'write',
    paths: (input) => [text(input.from), text(input.to)],
    pathAccess: ['delete', 'write'],
    takesFolders: true,
    request: (input) => ({
      operation: 'movePath',
      from: text(input.from),
      to: text(input.to),
    }),
  },
  {
    name: 'delete_path',
    labelKey: 'chatTools.files.deletePath',
    icon: 'mdi:delete-outline',
    description:
      'Moves a file or a folder to the trash, from where the user can restore it.',
    inputSchema: {
      type: 'object',
      properties: { path: PATH },
      required: ['path'],
    },
    access: 'delete',
    takesFolders: true,
    paths: (input) => [text(input.path)],
    request: (input) => ({ operation: 'deletePath', path: text(input.path) }),
  },
]

function profileCommandFileToolFits(
  spec: FileToolSpec,
  roots: readonly AiFileRoot[],
  profileFilesAccess?: ProfileCommandFilesAccess
): boolean {
  const isCreateOnlyProfileFiles =
    effectiveProfileCommandFilesAccess(profileFilesAccess) === 'readAndCreate'
  return (spec.pathAccess ?? [spec.access]).every((access) =>
    roots.some(
      (root) =>
        root[access] === 'allow' &&
        (!isCreateOnlyProfileFiles ||
          root.path !== PROFILE_FILES_ROOT ||
          access === 'read' ||
          spec.name === 'write_file')
    )
  )
}

/**
 * The file tools of a conversation: the files attached to it, read-only, and in
 * a profile chat with the files group on, the profile files and the projects it
 * has permissions for. Without the group the attachments are read through the
 * always-on `attachments` group. The folders and permissions are read for every
 * turn; Rust checks them again on every call
 */
export function createFileToolProvider(
  deps: FileToolsDependencies
): ChatToolProvider {
  // the roots a turn's tools were made with, for its instructions
  const turnFiles = new WeakMap<
    ChatToolContext,
    {
      roots: AiFileRoot[]
      projectRoot?: string
      profileCommandPolicy?: ProfileCommandFileAccessPolicy
      instructionResults: Map<string, readonly string[]>
    }
  >()
  const readVersions = createFileReadVersions()
  const conversationId = () => deps.getConversationId?.() ?? ''
  const sensitiveRules = () =>
    deps.getSensitiveFiles?.() ?? sensitiveFileRules(undefined)
  const projectInstructions = createProjectInstructions()

  /** A write or an edit names the version the conversation read */
  function withReadVersion(request: AiFileToolRequest): AiFileToolRequest {
    if (request.operation !== 'writeFile' && request.operation !== 'editFile')
      return request
    const readVersion = readVersions.get(conversationId(), request.path)
    return readVersion ? { ...request, readVersion } : request
  }

  /** Notes what a call read or wrote, and forgets what it moved or deleted */
  function noteVersions(request: AiFileToolRequest, output: AiFileToolOutput) {
    const id = conversationId()
    switch (output.operation) {
      case 'readFile':
      case 'writeFile':
      case 'editFile':
        if (output.version)
          readVersions.note(
            id,
            ['path' in request ? (request.path ?? '') : '', output.path],
            output.version
          )
        return
      case 'movePath':
        readVersions.forget(id, output.from)
        if (request.operation === 'movePath')
          readVersions.forget(id, request.from)
        return
      case 'deletePath':
        readVersions.forget(id, output.path)
        if (request.operation === 'deletePath')
          readVersions.forget(id, request.path)
        return
    }
  }

  function definition(
    spec: FileToolSpec,
    scope: FileToolScope,
    /** The roots of the turn, updated when a call finds them changed */
    turn: {
      roots: readonly AiFileRoot[]
      projectRoot?: string
      profileCommandPolicy?: ProfileCommandFileAccessPolicy
      instructionResults: Map<string, readonly string[]>
    },
    source: ToolSourceRef
  ): ChatToolDefinition {
    const inputOf = (input: unknown): Input => {
      const value = asInput(input)
      if (!turn.projectRoot) return value
      const resolved = { ...value }
      for (const key of ['path', 'from', 'to']) {
        if (
          typeof value[key] !== 'string' &&
          !(
            key === 'path' &&
            (spec.name === 'list_files' || spec.name === 'search_files')
          )
        )
          continue
        const path = text(value[key])
        if (!fileRootPathOf(path) && !/^(?:[\\/]|[A-Za-z]:)/.test(path)) {
          resolved[key] = path
            ? `${turn.projectRoot}/${path}`
            : turn.projectRoot
        }
      }
      return resolved
    }
    /**
     * The roots of a call with the access each needs; an empty path reaches all
     * that can be read. A root is undefined for a path outside of them all
     */
    const targetsOf = (input: Input) =>
      spec.paths(input).flatMap((path, index) => {
        const access = spec.pathAccess?.[index] ?? spec.access
        if (!isEmptyPath(path))
          return [{ root: fileRootOf(turn.roots, path), access }]
        return access === 'read'
          ? turn.roots
              .filter((root) => root.read !== 'deny')
              .map((root) => ({ root, access }))
          : []
      })

    /**
     * Whether a call names a file or folder that may hold secrets and the user
     * is to be asked about it; `deny` is refused by Rust, with a reason the
     * model is told
     */
    const asksForSensitive = (input: unknown) => {
      const rules = sensitiveRules()
      return (
        (rules.access === 'ask' ||
          (scope.context.kind === 'profileCommand' &&
            rules.access === 'deny')) &&
        spec
          .paths(inputOf(input))
          .some((path) => isSensitiveFilePath(rules, path))
      )
    }

    const profileFilesAskFor = (access: FileAccess, input: Input): boolean => {
      if (access === 'read') return false
      if (scope.context.kind === 'profileCommand') {
        const level = effectiveProfileCommandFilesAccess(
          turn.profileCommandPolicy?.profileFilesAccess
        )
        if (level === 'readAndCreate')
          return !(spec.name === 'write_file' && input.createOnly === true)
        return false
      }
      const level = effectiveProfileFilesAccess(deps.getProfileFilesAccess?.())
      if (level === 'full') return false
      if (level === 'write') return access === 'delete'
      return !(spec.name === 'write_file' && input.createOnly === true)
    }

    // the permissions of the roots of a call decide; the tool's policy may
    // ask for more
    const accessFor = (input: unknown): ProjectAccessMode => {
      const resolved = inputOf(input)
      const targets = targetsOf(resolved)
      // a path outside every root fails in Rust, with a reason for the model
      if (targets.some((target) => !target.root)) return 'allow'
      const access = stricterAccess(
        ...targets.map(({ root, access }) =>
          root!.path === PROFILE_FILES_ROOT &&
          profileFilesAskFor(access, resolved)
            ? stricterAccess(root![access], 'ask')
            : root![access]
        )
      )
      return asksForSensitive(input) ? stricterAccess(access, 'ask') : access
    }

    /**
     * "Always allow" raises the permission of the call's project or of the
     * profile's `workspace/` folder; deleting where writing asks raises both,
     * as the button says
     */
    const alwaysAllowTarget = (
      input: unknown
    ): ChatToolAlwaysAllowTarget | undefined => {
      // a file that may hold secrets asks whatever the project or workspace allows
      if (spec.access === 'read' || asksForSensitive(input)) return undefined
      const resolved = inputOf(input)
      const targets = targetsOf(resolved)
      if (targets.some((target) => !target.root)) return undefined
      const nonRead = targets.filter((target) => target.access !== 'read')
      const roots = [...new Set(nonRead.map((target) => target.root!))]
      // one root at a time: a move between two roots is allowed once/session
      if (roots.length !== 1) return undefined
      const root = roots[0]!
      if (root.path === PROFILE_FILES_ROOT) {
        const needed = new Set(nonRead.map((target) => target.access))
        const current = effectiveProfileFilesAccess(
          deps.getProfileFilesAccess?.()
        )
        if (needed.has('delete')) {
          return current === 'full'
            ? undefined
            : { kind: 'profileFiles', access: 'full' }
        }
        return current === 'readAndCreate'
          ? { kind: 'profileFiles', access: 'write' }
          : undefined
      }
      if (!root.path.startsWith(PROJECT_ROOT_PREFIX)) return undefined
      const needed = new Set(nonRead.map((target) => target.access))
      if (needed.has('delete') && root.write !== 'allow') needed.add('write')
      // only what still asks there, so that the button names what changes
      const operations = (['write', 'delete'] as const).filter(
        (operation) => needed.has(operation) && root[operation] !== 'allow'
      )
      if (!operations.length) return undefined
      return {
        kind: 'project',
        projectId: root.path.slice(PROJECT_ROOT_PREFIX.length),
        operations,
      }
    }

    /**
     * Fails when the permissions became stricter since the call was approved by
     * the roots of the turn, e.g. `allow` turned to `ask` in the settings: Rust
     * enforces `deny` only, so the call is not run without asking
     */
    const recheckAccess = async (input: unknown) => {
      const approved = accessFor(input)
      turn.roots = await deps.listRoots(scope)
      const now = accessFor(input)
      if (isStricterAccess(now, approved))
        throw new Error(
          'The access to this folder changed during the conversation: call the tool again to ask the user'
        )
    }

    const previews = new Map<string, AiFileChangePreview>()
    /** A file of instructions, read as the tools read, with the same checks */
    const readInstructionText: ReadInstructionText = async (
      path,
      maxCharacters
    ) => {
      try {
        const output = await deps.run(scope, {
          operation: 'readFile',
          path,
          maxCharacters,
        })
        if (output.operation !== 'readFile') return undefined
        return {
          text: output.content,
          isCut:
            output.nextOffset !== undefined ||
            output.nextCharacterOffset !== undefined,
        }
      } catch {
        // most folders have no such file
        return undefined
      }
    }

    /** The instructions for agents the call is to be given first */
    const instructionsFor = (input: unknown, limitCharacters: number) =>
      projectInstructions.pending(
        conversationId(),
        turn.roots,
        spec
          .paths(inputOf(input))
          .map((path) => ({
            path,
            isFolder: spec.takesFolders === true,
            isReading: spec.name === 'read_file',
          })),
        Math.floor(limitCharacters / 2),
        readInstructionText
      )

    const execute = async (input: unknown, options: ChatToolExecuteOptions) => {
      if (scope.context.kind === 'profileCommand') {
        turn.roots = profileCommandFileRoots(
          await deps.listRoots(scope),
          turn.profileCommandPolicy
        )
        if (accessFor(input) !== 'allow')
          throw new Error(
            'This file operation requires permission the profile command does not have'
          )
      } else {
        await recheckAccess(input)
      }
      if (options.signal.aborted) throw options.signal.reason
      const id = conversationId()
      for (const [callId, folders] of turn.instructionResults) {
        if (!options.hasToolResult?.(callId)) continue
        projectInstructions.note(id, folders)
        turn.instructionResults.delete(callId)
      }
      const instructions = await instructionsFor(
        input,
        spec.access === 'read'
          ? options.outputLimitCharacters
          : Math.max(512, options.outputLimitCharacters)
      )
      if (options.signal.aborted) throw options.signal.reason
      const noteInstructions = (output: string) => {
        if (instructions.text) {
          options.noteUntrustedContent?.()
          const limited = normalizeToolOutput(
            output,
            options.outputLimitCharacters
          )
          if (!limited.text.startsWith(instructions.text)) return output
        }
        if (instructions.folders.length && options.hasToolResult) {
          // Parallel calls from the same model step have not seen this output.
          turn.instructionResults.set(options.toolCallId, instructions.folders)
        } else {
          projectInstructions.note(id, instructions.folders)
        }
        return output
      }
      const preview = previews.get(options.toolCallId)
      previews.delete(options.toolCallId)
      if (spec.access !== 'read' && instructions.text) {
        return noteInstructions(
          `${instructions.text}\n\nFile change deferred. Review these instructions and issue the appropriate file operation again.`
        )
      }
      // the output keeps within the call's limit with the instructions before it
      const outputLimit = instructions.text
        ? Math.max(
            PAGE_NOTE_CHARACTERS + 1,
            options.outputLimitCharacters - instructions.text.length - 2
          )
        : options.outputLimitCharacters
      const request = withReadVersion(spec.request(inputOf(input), outputLimit))
      if (options.requiresApprovedPreview && !preview)
        throw new Error('The file change requires an approved preview')
      const output = preview
        ? await deps.run(scope, request, preview)
        : await deps.run(scope, request)
      noteVersions(request, output)
      const withInstructions = (text: string) =>
        instructions.text ? `${instructions.text}\n\n${text}` : text
      if (output.operation !== 'readDocument')
        return noteInstructions(withInstructions(formatFileToolOutput(output)))
      const documentText = await deps.readDocumentText(
        scope,
        output.path,
        output.mediaType
      )
      return noteInstructions(
        withInstructions(
          formatTextPage(
            pageText(
              documentText,
              (request.operation === 'readFile' ? request.offset : null) ??
                undefined,
              (request.operation === 'readFile' ? request.limit : null) ??
                undefined,
              pageCharacterLimit(outputLimit),
              (request.operation === 'readFile'
                ? request.characterOffset
                : null) ?? undefined
            ),
            output.path
          )
        )
      )
    }

    return {
      name: spec.name,
      source,
      annotations: ANNOTATIONS_OF[spec.access],
      // the project permissions decide; the profile files are the profile's own
      defaultPolicy: 'allow',
      readsPersonalData: true,
      ...(spec.givesContent ? { givesUntrustedContent: true } : {}),
      labelKey: spec.labelKey,
      icon: spec.icon,
      description: spec.description,
      inputSchema: spec.inputSchema,
      // In a command, the file tool explains refusals in its result.
      ...(scope.context.kind === 'profileCommand' ? {} : { accessFor }),
      ...(source === FILES_SOURCE ? { alwaysAllowTarget } : {}),
      approvalChoices: (input) =>
        asksForSensitive(input)
          ? {
              canAllowSession: true,
              canAllowBatch: false,
              canAllowAlways: false,
            }
          : {
              canAllowSession: true,
              canAllowBatch: true,
              canAllowAlways: true,
            },
      // a file that may hold secrets is allowed in the session by itself
      approvalScope: (input) =>
        spec
          .paths(inputOf(input))
          .map((path) =>
            isEmptyPath(path)
              ? '*'
              : isSensitiveFilePath(sensitiveRules(), path)
                ? path
                : (fileRootOf(turn.roots, path)?.path ?? path)
          )
          .join('>'),
      approvalNoticeKey: (input) =>
        asksForSensitive(input) ? 'chatTools.files.sensitiveNotice' : undefined,
      ...(spec.hasPreview
        ? {
            requiresPreviewForApproval: true,
            preview: async (
              input: unknown,
              _signal: AbortSignal,
              toolCallId?: string
            ) => {
              const change = await deps.preview(
                scope,
                withReadVersion(spec.request(inputOf(input), 0))
              )
              if (toolCallId) previews.set(toolCallId, change)
              return { kind: 'file-change' as const, ...change }
            },
          }
        : {}),
      execute,
    }
  }

  return {
    id: 'files',
    async tools(context) {
      const scope: FileToolScope = {
        context: context.callContext,
        attachments:
          context.scope.kind === 'profileCommand'
            ? []
            : (context.attachedFiles ?? []),
      }
      const { scope: toolScope } = context
      const hasFolders =
        (toolScope.kind === 'profile' &&
          isSourceAvailable(toolScope.catalog, FILES_SOURCE) &&
          isSourceEnabledInProfile(toolScope.settings, FILES_SOURCE)) ||
        (toolScope.kind === 'profileCommand' &&
          isSourceAvailable(toolScope.catalog, FILES_SOURCE))
      if (!hasFolders && !scope.attachments.length) return []
      let roots: AiFileRoot[]
      try {
        roots = await deps.listRoots(scope)
      } catch (error) {
        if (toolScope.kind === 'profileCommand') throw error
        deps.warn?.(`The file tools are unavailable: ${String(error)}`)
        return []
      }
      const profileCommandPolicy =
        toolScope.kind === 'profileCommand'
          ? {
              profileFilesAccess: toolScope.profileFilesAccess,
              projectPermissions: toolScope.projectPermissions,
            }
          : undefined
      if (toolScope.kind === 'profileCommand')
        roots = profileCommandFileRoots(roots, profileCommandPolicy)
      const projectId =
        hasFolders && toolScope.kind === 'profile'
          ? deps.getProjectId?.()
          : undefined
      const path = projectId ? `${PROJECT_ROOT_PREFIX}${projectId}` : undefined
      const turn = {
        roots,
        projectRoot:
          path && roots.some((root) => root.path === path) ? path : undefined,
        profileCommandPolicy,
        instructionResults: new Map<string, readonly string[]>(),
      }
      turnFiles.set(context, turn)
      if (hasFolders) {
        const specs =
          toolScope.kind === 'profileCommand'
            ? FILE_TOOLS.filter((spec) =>
                profileCommandFileToolFits(
                  spec,
                  roots,
                  toolScope.profileFilesAccess
                )
              )
            : FILE_TOOLS
        return specs.map((spec) => definition(spec, scope, turn, FILES_SOURCE))
      }
      // the user's own files of this conversation: read freely, never changed
      return FILE_TOOLS.filter((spec) => spec.access === 'read').map((spec) =>
        definition(spec, scope, turn, ATTACHMENTS_SOURCE)
      )
    },
    instructions(context) {
      const turn = turnFiles.get(context)
      if (!turn?.roots?.length) return undefined
      const isProfileCommand = context.scope.kind === 'profileCommand'
      const access = sensitiveRules().access
      return formatFileRoots(
        turn.roots,
        isProfileCommand ? profileCommandSensitiveAccess(access) : access,
        isProfileCommand,
        turn.projectRoot,
        turn.profileCommandPolicy?.profileFilesAccess
      )
    },
  }
}

/** The names of the file tools, to tell their calls in a chat */
export const FILE_TOOL_NAMES: ReadonlySet<string> = new Set(
  FILE_TOOLS.map((spec) => spec.name)
)

/** The file tools as the catalog lists them */
export const FILE_TOOL_CATALOG = FILE_TOOLS.map((spec) => ({
  name: spec.name,
  labelKey: spec.labelKey,
  annotations: ANNOTATIONS_OF[spec.access],
  defaultPolicy: 'allow' as const,
}))
