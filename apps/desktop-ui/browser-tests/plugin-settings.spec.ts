import { expect, test } from './support/fixtures'

test('saves a bundled plugin setting from its detail page', async ({
  page,
  desktop,
}) => {
  await page.goto('/')
  await page
    .getByRole('banner')
    .getByRole('button', { name: 'Settings' })
    .click()
  await page.getByRole('button', { name: 'All plugins', exact: true }).click()
  await page
    .locator('.plugin-card')
    .filter({ hasText: 'Search the internet' })
    .getByRole('button', { name: 'Search the internet', exact: true })
    .click()
  const url = page.locator('.plugin-card-body input[type="text"]')
  await url.fill('https://search.invalid/?q={query}')
  await expect
    .poll(() => desktop.userConfig.plugins.SearchInInternet?.settings.url)
    .toBe('https://search.invalid/?q={query}')
})
