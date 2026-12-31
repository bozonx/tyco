import { DESKTOP_EVENTS, type AiProject } from '@tyco/shared'
import type { Page } from '@playwright/test'

import { installLlm } from './support/llm'
import { FakeDesktopError } from './support/fake-desktop'
import { expect, test } from './support/fixtures'

// the radio input is visually hidden behind its label
const themeOption = (page: Page, label: string) =>
  page
    .getByRole('radiogroup', { name: 'Theme' })
    .getByText(label, { exact: true })

const generalTab = (page: Page) =>
  page.getByRole('button', { name: 'General', exact: true })

test.beforeEach(async ({ page }) => {
  await page.goto('/')
  await page
    .getByRole('banner')
    .getByRole('button', { name: 'Settings' })
    .click()
})

test('opens the command chooser with focus on Close and only command names', async ({
  page,
}) => {
  await expect(page.getByText('AI capabilities', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Commands', exact: true }).click()
  await page.getByRole('button', { name: 'Create a command' }).click()

  const dialog = page.getByRole('dialog', { name: 'New command' })
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused()
  await expect(
    dialog.getByRole('button', { name: 'Script / Command', exact: true })
  ).toBeVisible()
  await expect(
    dialog.getByText('Runs a shell command', { exact: false })
  ).toHaveCount(0)
})

test('groups history help at the section headings', async ({ page }) => {
  await page
    .getByRole('button', { name: 'History', exact: true })
    .last()
    .click()

  for (const name of ['Action and input history', 'Dialog history', 'Chats']) {
    const heading = page.getByRole('heading', { name: new RegExp(name) })
    await expect(
      heading.getByRole('button', { name: 'Information' })
    ).toHaveCount(1)
  }
  await expect(
    page
      .locator('.settings-section-body')
      .getByRole('button', { name: 'Information', exact: true })
  ).toHaveCount(0)
})

test('closes the interface language picker with mouse and keyboard', async ({
  page,
  desktop,
}) => {
  const picker = page.getByRole('combobox', { name: 'Interface language' })
  const list = page.getByRole('listbox', { name: 'Interface language' })
  const outside = generalTab(page)

  await outside.click()
  await picker.click()
  await expect(list).toBeVisible()
  await outside.click()
  await expect(list).toBeHidden()
  await expect(picker).not.toBeFocused()

  await picker.focus()
  await page.keyboard.press('Space')
  await expect(list).toBeVisible()
  const firstOption = list.getByRole('option').first()
  await expect(firstOption).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('ArrowDown')
  await expect(picker).toHaveAttribute(
    'aria-activedescendant',
    (await list.getByRole('option').nth(1).getAttribute('id'))!
  )
  await page.keyboard.press('Escape')
  await expect(list).toBeHidden()
  await expect(picker).toBeFocused()
  await expect(picker).toHaveText('System default')

  await page.keyboard.press('Space')
  await page.keyboard.press('Tab')
  await expect(list).toBeHidden()
  await expect(picker).not.toBeFocused()

  await picker.click()
  await list.getByRole('option', { name: 'Russian', exact: true }).click()
  await expect(list).toBeHidden()
  await expect.poll(() => desktop.userConfig.language.ui).toBe('ru-RU')
})

test('saves a changed setting and applies it', async ({ page, desktop }) => {
  await generalTab(page).click()
  await themeOption(page, 'Dark').click()

  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect.poll(() => desktop.userConfig.appearance.theme).toBe('dark')

  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await page
    .getByRole('banner')
    .getByRole('button', { name: 'Settings' })
    .click()
  await generalTab(page).click()
  await expect(
    page.getByRole('radio', { name: 'Dark', exact: true })
  ).toBeChecked()
})

test('reports a failed save', async ({ page, desktop }) => {
  desktop.handle('save_user_config', () => {
    throw new FakeDesktopError({ code: 'ioError', message: 'Disk is full' })
  })

  await generalTab(page).click()
  await themeOption(page, 'Dark').click()

  await expect(page.getByText('Settings could not be saved')).toBeVisible()
  expect(desktop.userConfig.appearance.theme).toBe('auto')
})

test('retries a failed save and keeps the saved value after reload', async ({
  page,
  desktop,
}) => {
  let canSave = false
  desktop.handle('save_user_config', ({ userConfig }) => {
    if (!canSave)
      throw new FakeDesktopError({
        code: 'invalidInput',
        message: 'Save rejected for browser test',
      })
    desktop.userConfig = structuredClone(userConfig)
    return { ...desktop.snapshot(), revision: 2 }
  })
  await generalTab(page).click()
  await themeOption(page, 'Dark').click()
  await expect(page.getByText('Settings could not be saved')).toBeVisible()
  canSave = true
  await page.getByRole('button', { name: 'Retry saving', exact: true }).click()
  await expect.poll(() => desktop.userConfig.appearance.theme).toBe('dark')
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
})

test('configures a connection and model through settings and uses them in chat', async ({
  page,
  desktop,
}) => {
  const llm = installLlm(desktop, false)
  desktop.userConfig.llm.models = []
  desktop.userConfig.llm.tasks.chat.modelId = ''
  await page.reload()
  await page
    .getByRole('banner')
    .getByRole('button', { name: 'Settings' })
    .click()
  await page.getByRole('button', { name: 'LLM', exact: true }).click()
  await page
    .getByRole('button', { name: 'Add connection', exact: true })
    .click()
  const connection = page.locator('.connection-card').last()
  await connection
    .getByRole('textbox', { name: 'Name', exact: true })
    .fill('Browser connection')
  await connection
    .getByRole('textbox', { name: 'Base URL', exact: true })
    .fill('http://llm.invalid/v1')
  await connection
    .getByRole('button', { name: 'Add model', exact: true })
    .click()
  const model = connection.locator('.model-row')
  await model
    .getByRole('textbox', { name: 'Name', exact: true })
    .fill('Browser model')
  await model
    .getByRole('textbox', { name: 'Model ID', exact: true })
    .fill('browser-model')
  await model.getByRole('switch', { name: 'Tool calling' }).click()
  await expect
    .poll(() =>
      desktop.userConfig.llm.models.some(
        (item) => item.providerModelId === 'browser-model' && item.canUseTools
      )
    )
    .toBe(true)
  await page.reload()
  await page
    .getByRole('banner')
    .getByRole('button', { name: 'Ask AI', exact: true })
    .click()
  await page
    .getByRole('textbox', { name: 'Enter text...' })
    .fill('Use the saved connection')
  await page.getByRole('button', { name: 'Send message', exact: true }).click()
  await llm.start()
  expect(JSON.parse(llm.requests[0]!.body).model).toBe('browser-model')
  await llm.chunk('The saved model works.')
  await llm.finish()
  await expect(
    page.getByRole('paragraph').filter({ hasText: 'The saved model works.' })
  ).toBeVisible()
})

test('creates a project with Enter and explains invalid edits', async ({
  page,
  desktop,
}) => {
  desktop.userConfig.isInDevelopment = true
  let stored: AiProject | undefined
  desktop.handle('list_ai_projects', () => (stored ? [stored] : []))
  desktop.handle('create_ai_project', ({ project }) => {
    stored = { ...project, revision: 'r1' }
    return 'r1'
  })
  let canSave = false
  desktop.handle('save_ai_project', ({ project }) => {
    if (!canSave)
      throw new FakeDesktopError({
        code: 'ioError',
        message: 'Project disk is full',
      })
    stored = { ...project, revision: 'r2' }
    return 'r2'
  })
  await page.reload()
  await page
    .getByRole('banner')
    .getByRole('button', { name: 'Settings' })
    .click()
  await page.getByRole('button', { name: 'AI Profiles', exact: true }).click()
  await page.getByRole('button', { name: 'New Project', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'New Project' })
  await dialog
    .getByRole('textbox', { name: 'Name', exact: true })
    .fill('Browser project')
  await dialog
    .getByRole('textbox', { name: 'Name', exact: true })
    .press('Enter')
  const name = page.getByRole('textbox', { name: 'Name', exact: true })
  await expect(name).toHaveValue('Browser project')
  await name.fill('')
  await expect(name).toHaveAttribute('aria-invalid', 'true')
  await expect(
    page.getByText('Enter a name; changes are not saved until then.')
  ).toBeVisible()
  expect(desktop.callsOf('save_ai_project')).toHaveLength(0)
  await name.fill('Renamed project')
  await generalTab(page).click()
  await expect(page.getByRole('radiogroup', { name: 'Theme' })).toBeVisible()
  await expect(
    page.getByText('Project disk is full', { exact: true })
  ).toBeVisible()
  expect(stored?.name).toBe('Browser project')
  canSave = true
  await page.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect.poll(() => stored?.name).toBe('Renamed project')
  expect(desktop.callsOf('create_ai_project')).toHaveLength(1)
  expect(desktop.callsOf('save_ai_project').at(-1)).toEqual(
    expect.objectContaining({
      project: expect.objectContaining({ name: 'Renamed project' }),
      expectedRevision: 'r1',
    })
  )

  await page.reload()
  await page
    .getByRole('banner')
    .getByRole('button', { name: 'Settings' })
    .click()
  await page.getByRole('button', { name: 'AI Profiles', exact: true }).click()
  await page
    .locator('.settings-entity-target')
    .filter({ hasText: 'Renamed project' })
    .click()
  await expect(name).toHaveValue('Renamed project')
})

test('moves a profile through its menu and selects the destination workspace', async ({
  page,
  desktop,
}) => {
  desktop.userConfig.isInDevelopment = true
  const profile = {
    id: 'writer',
    name: 'Writer',
    memoryMode: 'auto' as const,
    projectPermissions: {},
    createdAt: 1,
    updatedAt: 1,
  }
  desktop.handle('list_ai_workspaces', () =>
    ['', 'archive'].map((workspaceId) => ({
      workspaceId,
      name: workspaceId ? 'Archive' : 'Main',
      path: workspaceId ? '/test/archive' : '/test/main',
      isMain: !workspaceId,
      status: 'connected' as const,
      isWritableByOthers: false,
      chatHistory: {},
    }))
  )
  desktop.handle('list_ai_profiles', () => [profile])
  desktop.handle('move_ai_profile', () => {
    profile.id = 'archive:writer-copy'
    return { id: profile.id }
  })

  await page.reload()
  await page
    .getByRole('banner')
    .getByRole('button', { name: 'Settings' })
    .click()
  await page.getByRole('button', { name: 'AI Profiles', exact: true }).click()
  const writer = page.locator('.settings-entity').filter({ hasText: 'Writer' })
  await writer.getByRole('button', { name: 'More', exact: true }).click()
  await page.getByText('Move to workspace…', { exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Move “Writer”' })
  await expect(dialog.getByText('Archive', { exact: true })).toBeVisible()
  await dialog.getByRole('button', { name: 'Move', exact: true }).click()
  await expect(dialog).toBeHidden()
  expect(desktop.callsOf('move_ai_profile')).toEqual([
    { id: 'writer', workspaceId: 'archive' },
  ])
  await expect(writer).toBeVisible()

  const switcher = page.getByTestId('workspace-switcher')
  await switcher.getByText('Main', { exact: true }).click()
  await expect(writer).toHaveCount(0)
  await switcher.getByText('Archive', { exact: true }).click()
  await expect(writer).toBeVisible()
})

test('saves the project draft before converting it through the folder dialog', async ({
  page,
  desktop,
}) => {
  desktop.userConfig.isInDevelopment = true
  let project: AiProject = {
    id: 'notes',
    name: 'Notes',
    revision: 'r1',
    isExternal: false,
    createdAt: 1,
    updatedAt: 1,
  }
  desktop.handle('list_ai_projects', () => [project])
  desktop.handle('pick_directory', () => '/projects/notes')
  desktop.handle('inspect_ai_project_transfer', () => ({
    files: { fileCount: 1, totalBytes: 10, hasGit: false, outsideLinks: [] },
    takenNames: [],
    isOtherDisk: false,
    sharedFolderCount: 0,
  }))
  desktop.handle('save_ai_project', ({ project: updated }) => {
    project = { ...updated, revision: 'r2' }
    return 'r2'
  })
  desktop.handle('convert_ai_project', ({ targetPath }) => {
    project = {
      ...project,
      isExternal: true,
      targetPath: targetPath ?? undefined,
      revision: 'r3',
    }
    return { revision: 'r3', isSourceLeft: false }
  })

  await page.reload()
  await page
    .getByRole('banner')
    .getByRole('button', { name: 'Settings' })
    .click()
  await page.getByRole('button', { name: 'AI Profiles', exact: true }).click()
  await page
    .locator('.settings-entity-target')
    .filter({ hasText: 'Notes' })
    .click()
  await page
    .getByRole('textbox', { name: 'Name', exact: true })
    .fill('Updated notes')
  await page.getByTestId('project-convert').click()
  const dialog = page.getByRole('dialog', { name: 'Make the project external' })
  await dialog.getByTestId('project-folder-pick').click()
  await dialog
    .getByRole('button', { name: 'Make External', exact: true })
    .click()
  await expect(dialog).toBeHidden()
  await expect(page.getByText('/projects/notes', { exact: true })).toBeVisible()
  expect(project.name).toBe('Updated notes')
  expect(desktop.callsOf('convert_ai_project')).toEqual([
    {
      id: 'notes',
      targetPath: '/projects/notes',
      transferFiles: false,
      trashSource: false,
      expectedRevision: 'r2',
    },
  ])
})

test('leaves an open project page when its workspace is detached in another window', async ({
  page,
  desktop,
}) => {
  desktop.userConfig.isInDevelopment = true
  desktop.userConfig.aiVaults.attached = [
    { vaultId: 'archive', path: '/archive' },
  ]
  const main = {
    workspaceId: '',
    path: '/main',
    name: 'Main',
    status: 'connected' as const,
    isMain: true,
    isWritableByOthers: false,
    chatHistory: {},
  }
  const isAttached = () => desktop.userConfig.aiVaults.attached?.length
  desktop.handle('list_ai_workspaces', () => [
    main,
    ...(isAttached()
      ? [
          {
            ...main,
            workspaceId: 'archive',
            name: 'Archive',
            path: '/archive',
            isMain: false,
          },
        ]
      : []),
  ])
  desktop.handle('list_ai_projects', () =>
    ['notes', ...(isAttached() ? ['archive:notes'] : [])].map((id) => ({
      id,
      name: id === 'notes' ? 'Main notes' : 'Archive notes',
      isExternal: false,
      createdAt: 1,
      updatedAt: 1,
    }))
  )

  await page.reload()
  await page
    .getByRole('banner')
    .getByRole('button', { name: 'Settings' })
    .click()
  const profiles = page.getByRole('button', {
    name: 'AI Profiles',
    exact: true,
  })
  await profiles.click()
  await page
    .getByTestId('workspace-switcher')
    .getByText('Archive', { exact: true })
    .click()
  await page
    .locator('.settings-entity-target')
    .filter({ hasText: 'Archive notes' })
    .click()
  const name = page.getByRole('textbox', { name: 'Name', exact: true })
  await expect(name).toHaveValue('Archive notes')

  desktop.userConfig.aiVaults.attached = []
  await desktop.emit(DESKTOP_EVENTS.STATE_CHANGED, {
    ...desktop.snapshot(),
    revision: 100,
  })
  await expect(name).toHaveCount(0)
  await profiles.click()
  await expect(
    page.locator('.settings-entity-target').filter({ hasText: 'Main notes' })
  ).toBeVisible()
  await expect(
    page.locator('.settings-entity-target').filter({ hasText: 'Archive notes' })
  ).toHaveCount(0)
})
