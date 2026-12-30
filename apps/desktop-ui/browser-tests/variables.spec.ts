import { variableSecretId } from '@tyco/shared'

import { createCommand } from '../src/lib/commands/command-config'
import { FakeDesktopError } from './support/fake-desktop'
import { expect, test } from './support/fixtures'

test('persists a device variable and stores a secret outside user config', async ({
  page,
  desktop,
}) => {
  desktop.userConfig.variables = [
    { id: 'notes', name: 'NOTES' },
    { id: 'token', name: 'TOKEN', isSecret: true },
  ]
  desktop.userConfig.commands = [
    {
      ...createCommand('script', 'note'),
      name: 'Note',
      operationConfig: { command: 'printf %s {{var:NOTES}}' },
    },
  ]
  const id = variableSecretId('token')
  const value = 'fixture-secret'
  let hasSecret = false
  let canSaveSecret = false
  desktop.handle('set_secret', () => {
    if (!canSaveSecret) {
      throw new FakeDesktopError({
        code: 'ioError',
        message: 'Secret storage unavailable',
      })
    }
    hasSecret = true
  })
  desktop.handle('get_secret_statuses', () =>
    hasSecret ? { [id]: { available: true, origins: [] } } : {}
  )

  const openVariables = async () => {
    await page.goto('/')
    await page
      .getByRole('banner')
      .getByRole('button', { name: 'Settings' })
      .click()
    await page.getByRole('button', { name: 'Variables', exact: true }).click()
  }
  await openVariables()

  const notes = page.getByRole('textbox', {
    name: 'A path, an address or other text',
  })
  const secret = page.getByTestId('variable-secret-value-token')
  const password = secret.getByLabel('API key')
  const save = secret.getByRole('button', { name: 'Save key' })
  await expect(save).toBeDisabled()
  await notes.fill('/tmp/browser-notes')
  await expect
    .poll(() => desktop.userConfig.variableValues.notes)
    .toBe('/tmp/browser-notes')
  await page.getByTestId('variable-rename-notes').click()
  const name = page.getByTestId('variable-name-input-notes')
  await name.fill('NOTES_DIR')
  await name.press('Enter')
  await expect
    .poll(() => desktop.userConfig.commands[0]?.operationConfig.command)
    .toBe('printf %s {{var:NOTES_DIR}}')
  await password.fill(value)
  await save.click()
  await expect(page.getByText(/Secret storage unavailable/)).toBeVisible()
  await expect(password).toHaveValue(value)
  canSaveSecret = true
  await save.click()
  await expect(password).toHaveValue('')
  expect(desktop.callsOf('set_secret')).toEqual([
    { id, value, origins: null },
    { id, value, origins: null },
  ])
  expect(JSON.stringify(desktop.callsOf('save_user_config'))).not.toContain(
    value
  )

  await openVariables()
  await expect(notes).toHaveValue('/tmp/browser-notes')
  await expect(page.getByTestId('variable-name-notes')).toHaveText('NOTES_DIR')
  await expect(password).toHaveValue('')
  await expect(secret.getByRole('button', { name: 'Remove key' })).toBeVisible()
})
