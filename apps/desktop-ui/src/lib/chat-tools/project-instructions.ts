import type { AiFileRoot } from '@tyco/shared'

import { fileRootPathOf } from './file-location'

/**
 * The files of instructions for agents a folder of a project may have, as other
 * agents read them (AGENTS.md, then CLAUDE.md): the first found applies. Keep
 * in sync with `INSTRUCTION_FILES` in `files/sandbox.rs`
 */
export const PROJECT_INSTRUCTION_FILES = ['AGENTS.md', 'CLAUDE.md'] as const

/** How much of one file of instructions the model is given */
export const MAX_PROJECT_INSTRUCTION_CHARACTERS = 12_000

/** A part of a text file, as read */
export interface InstructionText {
  text: string
  /** The file goes on past `text` */
  isCut: boolean
}

/** The text of a file, or undefined when there is none or it cannot be read */
export type ReadInstructionText = (
  path: string,
  maxCharacters: number
) => Promise<InstructionText | undefined>

/** What a call is to be given before its output */
export interface PendingInstructions {
  /** Empty when there is nothing new */
  text: string
  /** The folders looked at, noted once the call succeeded */
  folders: string[]
}

const partsOf = (path: string) =>
  path.split(/[\\/]/).filter((part) => part && part !== '.')

/**
 * The folders of a project from its top down to where a path is: the path
 * itself when it names a folder. Undefined outside a project
 */
function projectFoldersOf(
  roots: readonly AiFileRoot[],
  path: string,
  isFolder: boolean
): { root: AiFileRoot; folders: string[] } | undefined {
  const rootPath = fileRootPathOf(path)
  const root = roots.find(
    (candidate) => candidate.path === rootPath && candidate.name
  )
  if (!rootPath || !root || root.unavailable) return undefined
  const parts = partsOf(path).slice(rootPath.split('/').length)
  const inner = isFolder ? parts : parts.slice(0, -1)
  const folders = [rootPath]
  for (const part of inner) folders.push(`${folders.at(-1)}/${part}`)
  return { root, folders }
}

/**
 * The instructions for agents of the projects a conversation works in, given to
 * the model with its first file call in a folder that has them: the top of a
 * project and every folder below on the way to the path, nearer ones last so
 * they weigh more. A conversation is given each file once
 */
export function createProjectInstructions() {
  /** The folders looked at in each conversation */
  const checked = new Map<string, Set<string>>()

  async function readFirst(
    readText: ReadInstructionText,
    folder: string,
    names: readonly string[],
    maxCharacters: number
  ) {
    for (const name of names) {
      const path = `${folder}/${name}`
      const found = await readText(path, maxCharacters)
      if (found) return { path, ...found }
    }
    return undefined
  }

  /**
   * What a call with these paths is to be given; `maxCharacters` caps the whole
   * text, `readText` reads as the call would. An explicit read of an
   * instruction file already returns its contents.
   */
  async function pending(
    conversationId: string,
    roots: readonly AiFileRoot[],
    paths: readonly { path: string; isFolder: boolean; isReading?: boolean }[],
    maxCharacters: number,
    readText: ReadInstructionText
  ): Promise<PendingInstructions> {
    const seen = checked.get(conversationId) ?? new Set<string>()
    const folders: string[] = []
    const blocks: string[] = []
    let remaining = Math.min(maxCharacters, MAX_PROJECT_INSTRUCTION_CHARACTERS)
    const named = new Set(
      paths
        .filter(({ isReading }) => isReading)
        .map(({ path }) => partsOf(path).join('/'))
    )
    for (const { path, isFolder } of paths) {
      const found = projectFoldersOf(roots, path, isFolder)
      if (!found) continue
      for (const folder of found.folders) {
        // a folder whose file finds no room is looked at with a later call
        if (seen.has(folder) || folders.includes(folder) || remaining <= 0)
          continue
        // the top's file is known from the roots; a folder below is looked into
        const names =
          folder === found.root.path
            ? found.root.instructionFile
              ? [found.root.instructionFile]
              : []
            : PROJECT_INSTRUCTION_FILES
        const file = await readFirst(readText, folder, names, remaining)
        if (file && named.has(file.path)) continue
        folders.push(folder)
        if (!file || (!file.text.trim() && !file.isCut)) continue
        remaining -= file.text.length
        const cut = file.isCut
          ? `\n[Only the start of ${file.path}: read it for the rest.]`
          : ''
        blocks.push(
          `<project-instructions path="${file.path}">\n${file.text.trim()}${cut}\n</project-instructions>`
        )
      }
    }
    const text = blocks.length
      ? `Instructions for agents of the folders this call reaches; follow them for work there:\n${blocks.join('\n')}`
      : ''
    return { text, folders }
  }

  /** Notes the folders of a call that succeeded, so they are not given again */
  function note(conversationId: string, folders: readonly string[]) {
    if (!folders.length) return
    const seen = checked.get(conversationId) ?? new Set<string>()
    for (const folder of folders) seen.add(folder)
    checked.set(conversationId, seen)
  }

  return { pending, note }
}
