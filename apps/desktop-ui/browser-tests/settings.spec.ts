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

test('describes the selected transcription provider and model', async ({
  page,
}) => {
  await page.getByRole('button', { name: 'Transcription', exact: true }).click()

  const provider = page.getByRole('combobox', { name: 'STT provider' })
  await expect(provider).toHaveAccessibleDescription(/supports Auto/)
  await page
    .getByRole('textbox', { name: 'Model', exact: true })
    .fill('nova-2-phonecall')
  await expect(provider).toHaveAccessibleDescription(/Deepgram uses English/)

  await provider.click()
  await page.getByRole('option', { name: 'Google Gemini Live' }).click()
  await expect(provider).toHaveAccessibleDescription(
    /automatically.*Google API key/
  )

  await provider.click()
  await page.getByRole('option', { name: 'sherpa-onnx (self-hosted)' }).click()
  await expect(provider).toHaveAccessibleDescription(
    /model is the one the server runs/
  )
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
  desktop.handle('create_ai_project', () => 'r1')
  desktop.handle('save_ai_project', () => 'r1')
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
  await expect.poll(() => desktop.callsOf('save_ai_project').length).toBe(1)
  expect(desktop.callsOf('create_ai_project')).toHaveLength(1)
})
