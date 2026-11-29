import { describe, expect, it } from 'vitest'

import {
  formatFileRoots,
  formatFileSize,
  formatFileToolOutput,
  formatTextPage,
  pageText,
} from './file-tool-format'

describe('file-tool-format', () => {
  it('pages a text by whole lines', () => {
    expect(pageText('a\nb\nc', 2, 1)).toEqual({
      content: 'b\n',
      startLine: 2,
      endLine: 2,
      totalLines: 3,
      nextOffset: 3,
    })
    expect(pageText('a\nbb\nc\n', 1, 10, 4)).toMatchObject({
      content: 'a\n',
      endLine: 1,
      nextOffset: 2,
    })
    expect(pageText('abcdef', 1, 10, 3).content).toBe('abc')
    expect(pageText('').totalLines).toBe(0)
    expect(() => pageText('a\n', 5)).toThrow('past the end')
  })

  it.each(['abcdef', '😀é文xyz', 'abcdef\nx\n'])(
    'reads long lines without losing characters: %s',
    (text) => {
      let offset = 1
      let characterOffset = 0
      let result = ''
      for (let pageCount = 0; pageCount < 10; pageCount++) {
        const page = pageText(text, offset, 10, 3, characterOffset)
        result += page.content
        if (page.nextOffset === undefined) break
        if (page.nextCharacterOffset !== undefined) {
          expect(formatTextPage(page, 'workspace/a.txt')).toContain(
            `offset ${page.nextOffset} and characterOffset ${page.nextCharacterOffset}`
          )
        }
        offset = page.nextOffset
        characterOffset = page.nextCharacterOffset ?? 0
      }
      expect(result).toBe(text)
    }
  )

  it.each([-1, 0.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects invalid character cursors: %s',
    (characterOffset) => {
      expect(() => pageText('abc', 1, 10, 3, characterOffset)).toThrow(
        'non-negative safe integer'
      )
    }
  )

  it('rejects cursors past the line and non-progressing page sizes', () => {
    expect(() => pageText('abc', 1, 10, 3, 3)).toThrow('past the end')
    expect(() => pageText('abc', 1, 10, 0)).toThrow('greater than zero')
  })

  it('gives a whole file as it is and notes a page', () => {
    expect(formatTextPage(pageText('a\nb\n'), 'workspace/a.md')).toBe('a\nb\n')
    expect(formatTextPage(pageText(''), 'workspace/a.md')).toBe(
      'workspace/a.md is empty.'
    )
    expect(formatTextPage(pageText('a\nb\n', 2), 'workspace/a.md')).toBe(
      'b\n\n\n[Lines 2-2 of 2 of workspace/a.md.]'
    )
  })

  it('lists, finds and confirms in plain lines', () => {
    expect(
      formatFileToolOutput({
        operation: 'listDir',
        path: 'workspace',
        entries: [
          { path: 'workspace/docs/', kind: 'dir' },
          { path: 'workspace/a.md', kind: 'file', size: 1 },
        ],
        isTruncated: true,
      })
    ).toBe(
      'workspace/docs/\nworkspace/a.md (1 B)\n[Listing truncated: list a subfolder, or use a pattern, to see more.]'
    )
    expect(
      formatFileToolOutput({
        operation: 'listDir',
        path: 'workspace',
        entries: [],
        isTruncated: false,
      })
    ).toBe('workspace is empty.')
    expect(
      formatFileToolOutput({
        operation: 'searchFiles',
        matches: [
          { path: 'workspace/a.md', line: 3, text: 'hello' },
          { path: 'workspace/b.md' },
        ],
        isTruncated: false,
      })
    ).toBe('workspace/a.md:3: hello\nworkspace/b.md')
    expect(
      formatFileToolOutput({
        operation: 'searchFiles',
        matches: [],
        isTruncated: false,
      })
    ).toBe('No matches.')
    expect(
      formatFileToolOutput({
        operation: 'writeFile',
        path: 'workspace/a.md',
        isCreated: true,
        bytes: 12,
        version: 'v1',
      })
    ).toBe('Created workspace/a.md (12 bytes).')
    expect(
      formatFileToolOutput({
        operation: 'editFile',
        path: 'workspace/a.md',
        replacementCount: 1,
        version: 'v2',
      })
    ).toBe('Edited workspace/a.md: 1 replacement.')
    expect(
      formatFileToolOutput({ operation: 'deletePath', path: 'workspace/a.md' })
    ).toBe('Moved workspace/a.md to the trash.')
  })

  it('tells sizes, dates and what a listing leaves out', () => {
    const modifiedAt = new Date(2026, 10, 20, 15, 30).getTime()
    expect(
      formatFileToolOutput({
        operation: 'listDir',
        path: 'projects/site',
        entries: [
          {
            path: 'projects/site/.env',
            kind: 'file',
            size: 52,
            modifiedAt,
            isSensitive: true,
          },
          {
            path: 'projects/site/build/',
            kind: 'dir',
            itemCount: 1,
            skipped: 'ignored',
          },
          {
            path: 'projects/site/node_modules/',
            kind: 'dir',
            itemCount: 340,
            skipped: 'generated',
          },
          { path: 'projects/site/report.pdf', kind: 'file', size: 1_258_291 },
        ],
        isTruncated: false,
        ignoredFileCount: 2,
      })
    ).toBe(
      [
        'projects/site/.env (52 B, 2026-11-20, may hold secrets)',
        'projects/site/build/ (1 item, not listed: .gitignore leaves it out)',
        'projects/site/node_modules/ (340 items, not listed: dependencies or caches)',
        'projects/site/report.pdf (1.2 MB)',
        '[2 files .gitignore leaves out are not listed: list with includeIgnored to see them.]',
      ].join('\n')
    )
    expect(formatFileSize(1023)).toBe('1023 B')
    expect(formatFileSize(1024)).toBe('1 KB')
    expect(formatFileSize(15 * 1024 * 1024)).toBe('15 MB')
    expect(
      formatFileToolOutput({
        operation: 'searchFiles',
        matches: [],
        isTruncated: false,
        skippedSensitive: ['projects/site/.env'],
      })
    ).toBe(
      'No matches.\n[Not searched, as they may hold secrets: projects/site/.env. Reading one with read_file asks the user.]'
    )
  })

  it('tells how files with secrets are treated, by the setting', () => {
    const roots = [
      {
        path: 'workspace',
        read: 'allow',
        write: 'allow',
        delete: 'allow',
      } as const,
    ]
    expect(formatFileRoots(roots)).toContain('asks the user every time')
    expect(formatFileRoots(roots, 'deny')).toContain(
      'does not let the file tools open them'
    )
    expect(formatFileRoots(roots, 'allow')).toContain('like other files')
    // the rules of project work come with a project only
    expect(formatFileRoots(roots)).not.toContain('Working in a project')
  })

  it('names the instructions file of a project and how to work there', () => {
    const text = formatFileRoots([
      {
        path: 'projects/site',
        name: 'Site',
        read: 'allow',
        write: 'ask',
        delete: 'ask',
        instructionFile: 'AGENTS.md',
      },
    ])
    expect(text).toContain('instructions in AGENTS.md')
    expect(text).toContain('AGENTS.md or CLAUDE.md')
    expect(text).toContain('Working in a project')
  })

  it('describes the roots with their permissions', () => {
    const text = formatFileRoots([
      { path: 'attachments', read: 'allow', write: 'deny', delete: 'deny' },
      { path: 'workspace', read: 'allow', write: 'allow', delete: 'allow' },
      {
        path: 'projects/site',
        name: 'Site',
        read: 'ask',
        write: 'deny',
        delete: 'deny',
      },
    ])
    expect(text).toContain('- attachments/ — the files the user attached')
    expect(text).toContain("- workspace/ — the profile's own folder")
    expect(text).toContain(
      `- projects/site/ — the user's project "Site"; reading asks the user first, changing not allowed.`
    )
    expect(text).toContain('without naming a place goes to workspace/')
    expect(text).toContain('goes in that project')
    expect(text).toContain('otherwise pick workspace/')
  })

  it('gives no saving rules without a workspace', () => {
    const text = formatFileRoots([
      { path: 'attachments', read: 'allow', write: 'deny', delete: 'deny' },
    ])
    expect(text).not.toContain('Where things go')
  })
})
