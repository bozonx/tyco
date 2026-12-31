import type { AiProfile } from '@tyco/shared'

import { chatToolName } from '../src/lib/chat-tools/tool-name'
import { expect, test } from './support/fixtures'
import { installLlm } from './support/llm'

test('streams and restores an Ask AI chat outside development mode', async ({
  page,
  desktop,
}) => {
  desktop.userConfig.isInDevelopment = false
  desktop.userConfig.dialog.isEnabled = true
  const llm = installLlm(desktop)
  desktop.userConfig.llm.models[0]!.canUseTools = true
  await page.goto('/')
  await expect(
    page
      .getByRole('banner')
      .getByRole('button', { name: 'Dialog', exact: true })
  ).toHaveCount(0)
  await page
    .getByRole('banner')
    .getByRole('button', { name: 'Ask AI', exact: true })
    .click()
  await page
    .getByRole('textbox', { name: 'Enter text...' })
    .fill('Explain browser isolation')
  await page.getByRole('button', { name: 'Send message', exact: true }).click()
  await llm.start()
  expect(JSON.parse(llm.requests[0]!.body).messages).toContainEqual(
    expect.objectContaining({
      role: 'user',
      content: 'Explain browser isolation',
    })
  )
  await llm.chunk('Each test has ')
  await expect(page.getByText('Each test has', { exact: true })).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Stop', exact: true })
  ).toBeVisible()
  await llm.chunk('its own context.')
  await llm.finish()
  await expect(
    page.getByRole('button', { name: 'Stop', exact: true })
  ).toHaveCount(0)
  await expect
    .poll(() => desktop.chats[0]?.messages.at(-1)?.content)
    .toBe('Each test has its own context.')
  await page.reload()
  await page
    .getByRole('banner')
    .getByRole('button', { name: 'Ask AI', exact: true })
    .click()
  await expect(
    page
      .getByRole('paragraph')
      .filter({ hasText: 'Each test has its own context.' })
  ).toBeVisible()
})

test('stops an in-flight response and retries from the UI', async ({
  page,
  desktop,
}) => {
  const llm = installLlm(desktop)
  desktop.userConfig.llm.models[0]!.canUseTools = true
  await page.goto('/')
  await page
    .getByRole('banner')
    .getByRole('button', { name: 'Ask AI', exact: true })
    .click()
  await page
    .getByRole('textbox', { name: 'Enter text...' })
    .fill('Count slowly')
  await page.getByRole('button', { name: 'Send message', exact: true }).click()
  await llm.start()
  await llm.chunk('One')
  await expect(page.getByText('One', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Stop', exact: true }).click()
  await expect
    .poll(() => desktop.callsOf('cancel_net_task'))
    .toContainEqual({ id: 1 })
  await page.getByRole('button', { name: 'Retry', exact: true }).click()
  await llm.start(1)
  await llm.chunk('One, two, three.', 1)
  await llm.finish(1)
  await expect(
    page.getByRole('paragraph').filter({ hasText: 'One, two, three.' })
  ).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Stop', exact: true })
  ).toHaveCount(0)
})

test('reports a provider error and recovers on retry', async ({
  page,
  desktop,
  expectDesktopError,
}) => {
  expectDesktopError(
    /LLM request "chat" failed:.*Browser test authorization denied/s
  )
  const llm = installLlm(desktop)
  desktop.userConfig.llm.models[0]!.canUseTools = true
  await page.goto('/')
  await page
    .getByRole('banner')
    .getByRole('button', { name: 'Ask AI', exact: true })
    .click()
  await page.getByRole('textbox', { name: 'Enter text...' }).fill('Try again')
  await page.getByRole('button', { name: 'Send message', exact: true }).click()
  await llm.fail()
  await expect(page.getByRole('alert')).toBeVisible()
  await page.getByRole('button', { name: 'Retry', exact: true }).click()
  await llm.start(1)
  await llm.chunk('Recovered answer.', 1)
  await llm.finish(1)
  await expect(
    page.getByRole('paragraph').filter({ hasText: 'Recovered answer.' })
  ).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('sends a text file from the clipboard without a message', async ({
  page,
  desktop,
}) => {
  const llm = installLlm(desktop)
  desktop.userConfig.llm.models[0]!.canUseTools = true
  desktop.handle('list_ai_file_roots', () => [
    { path: 'attachments', read: 'allow', write: 'deny', delete: 'deny' },
  ])
  desktop.handle('store_chat_file', ({ bytes }) => ({
    id: 'a'.repeat(64),
    size: bytes.length,
  }))
  await page.goto('/')
  await page
    .getByRole('banner')
    .getByRole('button', { name: 'Ask AI', exact: true })
    .click()
  const input = page.getByRole('textbox', { name: 'Enter text...' })
  await input.evaluate((element) => {
    const clipboardData = new DataTransfer()
    clipboardData.items.add(
      new File(['The launch code is ORCHID.'], 'launch.txt', {
        type: 'text/plain',
      })
    )
    element.dispatchEvent(
      new ClipboardEvent('paste', {
        clipboardData,
        bubbles: true,
        cancelable: true,
      })
    )
  })
  await expect(
    page.getByText('launch.txt', { exact: true }).first()
  ).toBeVisible()
  await page.getByRole('button', { name: 'Send message', exact: true }).click()
  await llm.start()
  expect(llm.requests[0]!.body).toContain('The launch code is ORCHID.')
  expect(llm.requests[0]!.body).toContain('attachments/launch.txt')
  await llm.chunk('The code is ORCHID.')
  await llm.finish()
  await expect(
    page.getByRole('paragraph').filter({ hasText: 'The code is ORCHID.' })
  ).toBeVisible()
  await expect
    .poll(() => desktop.chats[0]?.messages[0])
    .toMatchObject({
      role: 'user',
      content: '',
      attachments: [{ name: 'launch.txt' }],
    })
})

test('copies an image from the viewer and sends it with no text', async ({
  page,
  desktop,
}) => {
  const llm = installLlm(desktop)
  const model = desktop.userConfig.llm.models[0]!
  model.canUseTools = true
  model.canUseImages = true
  model.contextWindowTokens = 32_000
  const fixture = 'UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAdQmkrUqv+BiOh/AAA='
  const bytes = Uint8Array.from(Buffer.from(fixture, 'base64'))
  desktop.handle('store_chat_image', ({ meta }) => ({
    id: 'a'.repeat(64),
    name: meta.name ?? undefined,
    mediaType: 'image/webp',
    width: 1,
    height: 1,
    size: bytes.length,
  }))
  desktop.handle('read_chat_image', () => bytes.buffer)
  desktop.handle('copy_image', () => undefined)
  await page.goto('/')
  await page
    .getByRole('banner')
    .getByRole('button', { name: 'Ask AI', exact: true })
    .click()
  const input = page.getByRole('textbox', { name: 'Enter text...' })
  await input.evaluate((element, encoded) => {
    const image = Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0))
    const clipboardData = new DataTransfer()
    clipboardData.items.add(
      new File([image], 'capture.webp', { type: 'image/webp' })
    )
    element.dispatchEvent(
      new ClipboardEvent('paste', {
        clipboardData,
        bubbles: true,
        cancelable: true,
      })
    )
  }, fixture)

  const thumbnail = page.getByRole('button', { name: 'capture.webp' })
  await thumbnail.click()
  const viewer = page.getByRole('dialog', { name: 'capture.webp' })
  await expect(viewer.locator('.image-viewer-stage')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(viewer).not.toBeVisible()

  await thumbnail.click()
  const copy = viewer.getByRole('button', { name: 'Copy image' })
  await expect(copy).toBeEnabled()
  await page.keyboard.press('Tab')
  await expect(copy).toBeFocused()
  await copy.press('Enter')
  await expect(viewer.getByRole('button', { name: 'Copied' })).toBeVisible()
  expect(desktop.callsOf('copy_image')).toEqual([
    { meta: { width: 1, height: 1 }, bytes: new Uint8Array([18, 52, 86, 255]) },
  ])
  await viewer.getByRole('button', { name: 'Close image' }).click()

  await page.getByRole('button', { name: 'Send message', exact: true }).click()
  await llm.start()
  expect(llm.requests[0]!.body).toContain(`data:image/webp;base64,${fixture}`)
  await llm.chunk('The image came through.')
  await llm.finish()
  await expect
    .poll(() => desktop.chats[0]?.messages[0])
    .toMatchObject({
      role: 'user',
      content: '',
      images: [{ name: 'capture.webp' }],
    })
})

for (const [decision, kind] of [
  ['Allow', 'file'],
  ['Deny', 'file'],
  ['Allow', 'command'],
  ['Deny', 'command'],
  ['Allow', 'conflicting write'],
] as const) {
  test(`continues the answer after the user chooses ${decision} for a ${kind} tool`, async ({
    page,
    desktop,
  }) => {
    const llm = installLlm(desktop)
    desktop.userConfig.llm.models[0]!.canUseTools = true
    const isCommand = kind === 'command'
    const isConflict = kind === 'conflicting write'
    const conflictMessage =
      'The file changed since approval. Request a new preview.'
    const commandId = 'browser-command'
    const toolName = isCommand
      ? await chatToolName(commandId)
      : isConflict
        ? 'write_file'
        : 'read_file'
    const ipcCommand = isCommand ? 'execute_script_action' : 'run_ai_file_tool'
    if (isCommand) {
      desktop.userConfig.commands = [
        {
          id: commandId,
          name: 'Browser command',
          description: 'Returns the project status',
          operationId: 'script',
          operationConfig: { command: 'printf browser {{TEXT}}' },
          phrases: [],
          isEnabled: true,
          isVoiceEnabled: false,
          isLlmArgumentParsingEnabled: false,
          outputAction: 'none',
          isOutputLogged: false,
          isAvailableExternally: false,
        },
      ]
      desktop.handle('execute_script_action', () => ({
        success: true,
        detached: false,
        exitCode: 0,
        stdout: 'The project is ready.',
        stderr: '',
      }))
    }
    const profile = {
      id: 'browser-profile',
      name: 'Browser profile',
      modelId: 'browser-model',
      memoryMode: 'auto' as const,
      projectPermissions: {},
      createdAt: 1,
      updatedAt: 1,
      tools: {
        sources: {},
        tools: { 'core:files:read_file': 'ask' as const },
        pickedCommandIds: isCommand ? [commandId] : [],
      },
    }
    desktop.handle('list_ai_profiles', () => [profile])
    desktop.handle('get_ai_profile', () => profile)
    desktop.handle('read_ai_profile_soul', () => ({
      content: '',
      revision: '',
    }))
    desktop.handle('list_ai_file_roots', () => [
      { path: 'workspace', read: 'ask', write: 'ask', delete: 'ask' },
    ])
    desktop.handle('run_ai_file_tool', () => ({
      operation: 'readFile',
      path: 'workspace/note.txt',
      content: 'The project is ready.',
      startLine: 1,
      endLine: 1,
      totalLines: 1,
    }))
    const preview = {
      path: 'workspace/note.txt',
      before: 'Original note',
      after: 'Proposed note',
    }
    let diskContent = preview.before
    if (isConflict) {
      desktop.handle('preview_ai_file_change', () => preview)
      desktop.handle('run_ai_file_tool', () => {
        if (diskContent !== preview.before) throw new Error(conflictMessage)
        diskContent = preview.after
        return {
          operation: 'writeFile',
          path: preview.path,
          isCreated: false,
          bytes: Buffer.byteLength(diskContent),
          version: 'updated',
        }
      })
    }
    await page.goto('/')
    await page
      .getByRole('banner')
      .getByRole('button', { name: 'Browser profile', exact: true })
      .click()
    await page
      .getByRole('textbox', { name: 'Enter text...' })
      .fill('Read the project note')
    await page
      .getByRole('button', { name: 'Send message', exact: true })
      .click()
    await llm.start()
    expect(JSON.parse(llm.requests[0]!.body).tools).toContainEqual(
      expect.objectContaining({
        function: expect.objectContaining({ name: toolName }),
      })
    )
    await llm.toolCall(
      toolName,
      isCommand
        ? { text: 'input marker' }
        : isConflict
          ? { path: preview.path, content: preview.after }
          : { path: preview.path }
    )
    await expect(
      page.getByRole('button', { name: decision, exact: true })
    ).toBeVisible()
    expect(desktop.callsOf(ipcCommand)).toHaveLength(0)
    if (isConflict) {
      await expect(
        page.getByText(`+ ${preview.after}`, { exact: true })
      ).toBeVisible()
      diskContent = 'Concurrent change'
    }
    await page.getByRole('button', { name: decision, exact: true }).click()
    await llm.start(1)
    const messages = JSON.parse(llm.requests[1]!.body).messages
    expect(messages).toContainEqual(
      expect.objectContaining({ role: 'tool', tool_call_id: 'browser-call' })
    )
    if (isConflict) {
      expect(desktop.callsOf(ipcCommand)).toEqual([
        expect.objectContaining({
          preview,
          request: expect.objectContaining({
            operation: 'writeFile',
            content: preview.after,
          }),
        }),
      ])
      expect(diskContent).toBe('Concurrent change')
      expect(JSON.stringify(messages)).toContain(conflictMessage)
    } else if (decision === 'Allow') {
      if (isCommand) {
        expect(desktop.callsOf(ipcCommand)).toEqual([
          {
            request: expect.objectContaining({
              commandId,
              text: 'input marker',
              captureOutput: true,
            }),
          },
        ])
      } else
        expect(desktop.callsOf(ipcCommand)).toEqual([
          {
            context: { kind: 'profile', profileId: profile.id },
            attachments: [],
            request: expect.objectContaining({
              operation: 'readFile',
              path: 'workspace/note.txt',
            }),
          },
        ])
      expect(JSON.stringify(messages)).toContain('The project is ready.')
    } else {
      expect(desktop.callsOf(ipcCommand)).toHaveLength(0)
    }
    await llm.chunk(
      decision === 'Allow'
        ? 'The note says the project is ready.'
        : 'The file was not read.',
      1
    )
    await llm.finish(1)
    await expect(
      page.getByRole('button', { name: 'Stop', exact: true })
    ).toHaveCount(0)
    await expect(
      page
        .getByRole('paragraph')
        .filter({
          hasText:
            decision === 'Allow'
              ? 'The note says the project is ready.'
              : 'The file was not read.',
        })
    ).toBeVisible()

    if (isCommand && decision === 'Allow') {
      await expect
        .poll(() => desktop.chats[0]?.messages.at(-1)?.content)
        .toBe('The note says the project is ready.')
      await llm.answer('Project status', 2)
      await expect.poll(() => desktop.chats[0]?.title).toBe('Project status')
      await page.reload()
      await page
        .getByRole('banner')
        .getByRole('button', { name: profile.name, exact: true })
        .click()
      await expect(
        page.getByText('The note says the project is ready.', { exact: true })
      ).toBeVisible()
      await page
        .getByRole('textbox', { name: 'Enter text...' })
        .fill('Summarize the previous result')
      await page
        .getByRole('button', { name: 'Send message', exact: true })
        .click()
      await llm.start(3)
      const restored = JSON.parse(llm.requests[3]!.body).messages
      expect(restored).toContainEqual(
        expect.objectContaining({
          role: 'tool',
          tool_call_id: 'browser-call',
          content: expect.stringContaining('The project is ready.'),
        })
      )
      expect(desktop.callsOf(ipcCommand)).toHaveLength(1)
      await llm.chunk('The project is ready.', 3)
      await llm.finish(3)
    }
  })
}

test('uses project access from settings in the next profile chat request', async ({
  page,
  desktop,
}) => {
  const llm = installLlm(desktop)
  desktop.userConfig.isInDevelopment = true
  desktop.userConfig.llm.models[0]!.canUseTools = true
  let profile: AiProfile = {
    id: 'writer',
    name: 'Browser writer',
    modelId: 'browser-model',
    memoryMode: 'off',
    projectPermissions: {},
    createdAt: 1,
    updatedAt: 1,
    revision: 'r1',
  }
  desktop.handle('list_ai_profiles', () => [profile])
  desktop.handle('get_ai_profile', () => profile)
  desktop.handle('read_ai_profile_soul', () => ({ content: '', revision: '' }))
  desktop.handle('save_ai_profile', ({ profile: updated }) => {
    profile = {
      ...updated,
      revision: 'r' + (Number(profile.revision?.slice(1)) + 1),
    }
    return profile.revision!
  })
  desktop.handle('list_ai_projects', () =>
    ['docs', 'archive:docs'].map((id) => ({
      id,
      name: id === 'docs' ? 'Project notes' : 'Archive notes',
      isExternal: false,
      createdAt: 1,
      updatedAt: 1,
    }))
  )
  desktop.handle('list_ai_file_roots', () =>
    profile.projectPermissions.docs
      ? [
          {
            path: 'projects/docs',
            name: 'Project notes',
            read: 'allow',
            write: 'ask',
            delete: 'ask',
          },
        ]
      : []
  )

  const openSettings = async () => {
    await page
      .getByRole('banner')
      .getByRole('button', { name: 'Settings' })
      .click()
    await page.getByRole('button', { name: 'AI Profiles', exact: true }).click()
    await page
      .locator('.settings-entity-target')
      .filter({ hasText: 'Browser writer' })
      .click()
  }
  const send = async () => {
    await page.reload()
    await page
      .getByRole('banner')
      .getByRole('button', { name: 'Browser writer', exact: true })
      .click()
    await page
      .getByRole('textbox', { name: 'Enter text...' })
      .fill('What files are available?')
    const index = llm.requests.length
    await page
      .getByRole('button', { name: 'Send message', exact: true })
      .click()
    await llm.start(index)
    const body = llm.requests[index]!.body
    await llm.chunk('Checked available files.', index)
    await llm.finish(index)
    await expect(
      page.getByRole('button', { name: 'Stop', exact: true })
    ).toHaveCount(0)
    return body
  }

  await page.goto('/')
  await openSettings()
  await page
    .getByRole('button', { name: 'Connect a project', exact: true })
    .click()
  await expect(
    page.getByRole('menuitem', { name: 'Archive notes' })
  ).toHaveCount(0)
  await page.getByRole('menuitem', { name: 'Project notes' }).click()
  await expect
    .poll(() => Object.keys(profile.projectPermissions))
    .toEqual(['docs'])
  expect(await send()).toContain('projects/docs')

  await openSettings()
  await page.getByRole('button', { name: 'Remove access', exact: true }).click()
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Disconnect', exact: true })
    .click()
  await expect.poll(() => profile.projectPermissions).toEqual({})
  expect(await send()).not.toContain('projects/docs')
})

test('uses the new project path in a file call in the same chat turn', async ({
  page,
  desktop,
}) => {
  const llm = installLlm(desktop)
  desktop.userConfig.isInDevelopment = true
  desktop.userConfig.llm.models[0]!.canUseTools = true
  const profile = {
    id: 'writer',
    name: 'Project writer',
    modelId: 'browser-model',
    memoryMode: 'off' as const,
    projectPermissions: {},
    createdAt: 1,
    updatedAt: 1,
  }
  let project: import('@tyco/shared').AiProject | undefined
  desktop.handle('list_ai_profiles', () => [profile])
  desktop.handle('get_ai_profile', () => profile)
  desktop.handle('read_ai_profile_soul', () => ({ content: '', revision: '' }))
  desktop.handle('list_ai_projects', () => (project ? [project] : []))
  desktop.handle('list_ai_file_roots', () =>
    project
      ? [
          {
            path: 'projects/drafts',
            name: project.name,
            read: 'allow',
            write: 'allow',
            delete: 'ask',
          },
        ]
      : []
  )
  desktop.handle('run_ai_project_create', ({ name }) => {
    project = {
      id: 'drafts',
      name,
      isExternal: false,
      createdAt: 1,
      updatedAt: 1,
    }
    return project
  })
  desktop.handle('run_ai_file_tool', () => ({
    operation: 'listDir',
    path: 'projects/drafts',
    entries: [],
    isTruncated: false,
  }))

  await page.goto('/')
  await page
    .getByRole('banner')
    .getByRole('button', { name: 'Project writer', exact: true })
    .click()
  await page
    .getByRole('textbox', { name: 'Enter text...' })
    .fill('Create a project named Drafts and list its files')
  await page.getByRole('button', { name: 'Send message', exact: true }).click()
  await llm.start()
  expect(llm.requests[0]!.body).toContain('create_project')
  await llm.toolCall('create_project', { name: 'Drafts' })
  await page.getByRole('button', { name: 'Allow', exact: true }).click()

  await llm.start(1)
  expect(llm.requests[1]!.body).toContain('projects/drafts/')
  await llm.toolCall(
    'list_files',
    { path: 'projects/drafts/' },
    1,
    'list-drafts'
  )
  await llm.start(2)
  expect(desktop.callsOf('run_ai_file_tool')).toContainEqual(
    expect.objectContaining({
      request: expect.objectContaining({
        operation: 'listDir',
        path: 'projects/drafts/',
      }),
    })
  )
  await llm.chunk('Drafts is ready.', 2)
  await llm.finish(2)
  await expect(
    page.getByRole('paragraph').filter({ hasText: 'Drafts is ready.' })
  ).toBeVisible()
})
