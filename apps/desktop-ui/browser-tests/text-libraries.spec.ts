import { expect, test } from './support/fixtures'

test('creates a reusable prompt and restores it after reload', async ({
  page,
  desktop,
}) => {
  await page.goto('/')
  const openPrompts = async () => {
    await page
      .getByRole('banner')
      .getByRole('button', { name: 'Settings' })
      .click()
    await page.getByRole('button', { name: 'Prompts', exact: true }).click()
  }
  await openPrompts()
  await page.getByRole('button', { name: 'Add prompt', exact: true }).click()
  await page
    .getByRole('textbox', { name: 'Name', exact: true })
    .last()
    .fill('Review the release notes')
  await page
    .getByRole('textbox', { name: 'Prompt', exact: true })
    .last()
    .fill('Find missing upgrade instructions.')
  await expect
    .poll(() => JSON.stringify(desktop.userConfig))
    .toContain('Find missing upgrade instructions.')
  await page.reload()
  await openPrompts()
  await expect(
    page.getByRole('textbox', { name: 'Name', exact: true }).last()
  ).toHaveValue('Review the release notes')
})

for (const { tab, library } of [
  { tab: 'Styling', library: 'styling' },
  { tab: 'Transformation', library: 'transformations' },
] as const) {
  test(`saves a ${tab.toLowerCase()} rule and keeps its shortcut slot`, async ({
    page,
    desktop,
  }) => {
    await page.goto('/')
    const openLibrary = async () => {
      await page
        .getByRole('banner')
        .getByRole('button', { name: 'Settings' })
        .click()
      await page.getByRole('button', { name: tab, exact: true }).click()
    }
    await openLibrary()
    const slotIndex = await page
      .locator('.shortcut-slot')
      .evaluateAll((slots) =>
        slots.findIndex((slot) => slot.classList.contains('is-empty'))
      )
    expect(slotIndex).toBeGreaterThanOrEqual(0)
    const slot = page.locator('.shortcut-slot').nth(slotIndex)
    await slot.getByRole('button', { name: 'Add', exact: true }).click()
    await slot
      .getByRole('textbox', { name: 'Name', exact: true })
      .fill('Release summary')
    await slot
      .getByRole('textbox', { name: 'Rule', exact: true })
      .fill('Preserve the upgrade steps.')
    await expect
      .poll(
        () =>
          desktop.userConfig[library].items.find(
            ({ name }) => name === 'Release summary'
          )?.rule
      )
      .toBe('Preserve the upgrade steps.')
    await page.reload()
    await openLibrary()
    await expect(
      slot.getByRole('textbox', { name: 'Name', exact: true })
    ).toHaveValue('Release summary')
  })
}

test('keeps a favorite snippet in the text library across reload', async ({
  page,
  desktop,
}) => {
  await page.goto('/')
  const openFavorites = async () => {
    await page
      .getByRole('banner')
      .getByRole('button', { name: 'Settings' })
      .click()
    await page.getByRole('button', { name: 'Favorites', exact: true }).click()
  }
  await openFavorites()
  await page.getByRole('button', { name: 'Add favorite', exact: true }).click()
  const snippet = page.locator('.favorite-card').last()
  const field = snippet.locator('textarea')
  await field.fill('Please follow the upgrade instructions.')
  await expect
    .poll(() =>
      desktop.userConfig.favorites.items.some(
        ({ text }) => text === 'Please follow the upgrade instructions.'
      )
    )
    .toBe(true)
  await page.reload()
  await openFavorites()
  await expect(field).toHaveValue('Please follow the upgrade instructions.')
})
