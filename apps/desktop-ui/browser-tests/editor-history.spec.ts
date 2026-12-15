import type { Page } from '@playwright/test'

import { expect, test } from './support/fixtures'

test.beforeEach(async ({ page, desktop }) => {
  const now = Date.now()
  desktop.history = [
    { id: 'sent', text: 'Sent text', kind: 'output', createdAt: now - 60_000 },
    {
      id: 'draft',
      text: 'Draft text',
      kind: 'draft',
      createdAt: now - 120_000,
    },
  ]
  await page.goto('/')
  await page
    .getByRole('banner')
    .getByRole('button', { name: 'History' })
    .click()
})

const historyItem = (page: Page, id: string) =>
  page.locator(`[data-history-id="${id}"]`)

// item actions appear on hover, as for a mouse user
const itemAction = async (page: Page, id: string, name: string) => {
  const item = historyItem(page, id)
  await item.hover()
  return item.getByRole('button', { name })
}

test('puts an item into the editor', async ({ page }) => {
  await (await itemAction(page, 'sent', 'Put into editor')).click()

  await expect(page.getByRole('textbox', { name: 'Text editor' })).toHaveText(
    'Sent text'
  )
})

test('wraps filter buttons to a second row on narrower screens', async ({
  page,
}) => {
  await page.setViewportSize({ width: 700, height: 600 })
  const options = page.locator('.history-filters .segmented-option')
  const count = await options.count()
  expect(count).toBeGreaterThan(1)
  const firstBox = await options.first().boundingBox()
  const lastBox = await options.last().boundingBox()
  expect(firstBox).not.toBeNull()
  expect(lastBox).not.toBeNull()
  expect(lastBox!.y).toBeGreaterThan(firstBox!.y)
})
