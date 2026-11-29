import { DESKTOP_EVENTS } from '@tyco/shared'

import { expect, test } from './support/fixtures'

test('starts from the desktop state without unknown commands', async ({
  page,
  desktop,
}) => {
  await page.goto('/')

  await expect(page.getByRole('textbox', { name: 'Text editor' })).toBeVisible()
  expect(desktop.callsOf('get_desktop_state')).toHaveLength(1)
  expect([...desktop.unhandledCommands]).toEqual([])
})

test('navigates between the main pages', async ({ page }) => {
  await page.goto('/')
  const banner = page.getByRole('banner')

  await banner.getByRole('button', { name: 'History' }).click()
  await expect(
    page.getByRole('searchbox', { name: 'Search history...' })
  ).toBeVisible()

  await banner.getByRole('button', { name: 'Settings' }).click()
  await expect(
    page.getByRole('navigation', { name: 'Settings', exact: true })
  ).toBeVisible()

  await banner.getByRole('button', { name: 'Editor' }).click()
  await expect(page.getByRole('textbox', { name: 'Text editor' })).toBeVisible()
})

test('scrolls profile tabs while keeping the rest of the top bar visible', async ({
  page,
  desktop,
}) => {
  desktop.userConfig.appearance.uiScalePercent = 150
  desktop.userConfig.dialog.isEnabled = true
  desktop.handle('list_ai_profiles', () =>
    Array.from({ length: 8 }, (_, index) => ({
      id: `profile-${index + 1}`,
      name: `Profile ${index + 1}`,
      memoryMode: 'auto' as const,
      projectPermissions: {},
      createdAt: 1,
      updatedAt: 1,
    }))
  )
  await page.setViewportSize({ width: 320, height: 600 })
  await page.goto('/')

  const banner = page.getByRole('banner')
  const navigation = banner.getByRole('navigation', { name: 'TyCo' })
  const settings = banner.getByRole('button', { name: 'Settings' })
  const tabs = navigation.locator('.profile-tabs')
  await expect(tabs).toHaveClass(/has-hidden-end/)

  const lastTab = tabs.getByRole('button', { name: 'Profile 8' })
  await lastTab.focus()
  await expect(lastTab).toBeFocused()
  await expect(tabs).toHaveClass(/has-hidden-start/)
  for (const name of ['Editor', 'Dialog', 'Ask AI', 'History', 'Settings']) {
    await expect(
      banner.getByRole('button', { name, exact: true })
    ).toBeInViewport({ ratio: 1 })
  }

  await settings.click()
  await expect(
    page.getByRole('navigation', { name: 'Settings', exact: true })
  ).toBeVisible()
})

test('keeps the first dialog message in place during marquee selection', async ({
  page,
  desktop,
}) => {
  desktop.userConfig.dialog.isEnabled = true
  desktop.userConfig.dialog.isHistoryOpen = true
  desktop.dialogs = [
    {
      id: 'saved-dialog',
      title: 'Saved call',
      startedAt: 1000,
      updatedAt: 2000,
      source: 'system',
      translationTargetLanguage: '',
      segments: [
        {
          id: 'first',
          side: 'remote',
          startMs: 1000,
          endMs: 2000,
          text: 'First message',
          translationState: 'idle',
        },
      ],
    },
  ]
  await page.goto('/')
  await page
    .getByRole('banner')
    .getByRole('button', { name: 'Dialog', exact: true })
    .click()
  await page.getByRole('button', { name: /Saved call/ }).click()

  const feed = page.getByRole('log', { name: 'Dialog transcript' })
  const message = feed.getByText('First message', { exact: true })
  await expect(message).toBeVisible()
  const before = (await message.boundingBox())!
  const feedBounds = (await feed.boundingBox())!
  await page.mouse.move(feedBounds.x + 3, before.y + 2)
  await page.mouse.down()
  await page.mouse.move(before.x + 10, before.y + 12, { steps: 5 })
  await page.mouse.up()

  await expect(
    page.getByRole('toolbar', { name: 'Selection actions' })
  ).toBeVisible()
  expect((await message.boundingBox())?.y).toBe(before.y)
})

// WebKit cannot grant clipboard-write; verify the real clipboard in Chromium.
test.describe('copying', { tag: '@chromium' }, () => {
  test.use({ permissions: ['clipboard-read', 'clipboard-write'] })

  test('copies the editor text and records it in the history', async ({
    page,
    desktop,
  }) => {
    await page.goto('/')
    await page.getByRole('textbox', { name: 'Text editor' }).click()
    await page.keyboard.type('Hello from the editor')

    await page.getByRole('button', { name: 'Copy', exact: true }).click()

    await expect(page.getByText('Copied')).toBeVisible()
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      'Hello from the editor'
    )
    await expect
      .poll(() => desktop.history.map(({ text, kind }) => ({ text, kind })))
      .toEqual([{ text: 'Hello from the editor', kind: 'output' }])
  })
})

test('opens text the desktop sends to the main editor', async ({
  page,
  desktop,
}) => {
  await page.goto('/')
  await page
    .getByRole('banner')
    .getByRole('button', { name: 'History' })
    .click()

  await desktop.emit(DESKTOP_EVENTS.OPEN_MAIN_EDITOR, {
    text: 'Text from another window',
  })

  await expect(page.getByRole('textbox', { name: 'Text editor' })).toHaveText(
    'Text from another window'
  )
})

test('applies a config changed by another window', async ({
  page,
  desktop,
}) => {
  await page.goto('/')
  await expect(page.getByRole('textbox', { name: 'Text editor' })).toBeVisible()
  desktop.userConfig.appearance.theme = 'eInk'

  await desktop.emit(DESKTOP_EVENTS.STATE_CHANGED, {
    ...desktop.snapshot(),
    revision: 100,
  })

  await expect(page.locator('html')).toHaveAttribute('data-theme', 'eInk')
})
