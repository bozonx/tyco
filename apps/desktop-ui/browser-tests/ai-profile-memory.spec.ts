import { FakeDesktopError } from './support/fake-desktop'
import { expect, test } from './support/fixtures'

test('saves a memory edit against the correct profile and reopens the saved file', async ({
  page,
  desktop,
}) => {
  const profile = {
    id: 'archive:memory-profile',
    name: 'Memory profile',
    memoryMode: 'auto' as const,
    projectPermissions: {},
    createdAt: 1,
    updatedAt: 1,
  }
  let saved = 'Write release notes in plain language.'
  desktop.handle('list_ai_workspaces', () => [
    {
      workspaceId: '',
      name: 'Main',
      path: '/test/main',
      isMain: true,
      status: 'connected',
      isWritableByOthers: false,
      chatHistory: {},
    },
    {
      workspaceId: 'archive',
      name: 'Archive',
      path: '/test/archive',
      isMain: false,
      status: 'connected',
      isWritableByOthers: false,
      chatHistory: {},
    },
  ])
  const mainProfile = {
    ...profile,
    id: 'memory-profile',
    name: 'Main memory profile',
  }
  const localMemory = 'Instructions kept in the main workspace.'
  desktop.handle('list_ai_profiles', () => [mainProfile, profile])
  desktop.handle('get_ai_profile', ({ id }) =>
    id === profile.id ? profile : mainProfile
  )
  desktop.handle('read_ai_profile_soul', () => ({ content: '', revision: '' }))
  desktop.handle('list_ai_file_roots', () => [])
  desktop.handle('list_ai_profile_memory_topics', () => [
    {
      file: 'core.md',
      title: 'Core memory',
      bytes: saved.length,
      characters: saved.length,
      updatedAt: 1,
    },
  ])
  desktop.handle('peek_ai_profile_memory', ({ profileId }) =>
    profileId === profile.id ? saved : localMemory
  )
  desktop.handle(
    'save_ai_profile_memory',
    ({ profileId, content, expectedContent }) => {
      expect(profileId).toBe(profile.id)
      if (expectedContent !== saved)
        throw new FakeDesktopError({
          code: 'staleRevision',
          message: 'Memory changed on disk',
        })
      saved = content
    }
  )

  await page.goto('/')
  await page
    .getByRole('banner')
    .getByRole('button', { name: 'Settings' })
    .click()
  await page.getByRole('button', { name: 'AI Profiles', exact: true }).click()
  await expect(
    page
      .locator('.settings-entity-target')
      .filter({ hasText: 'Main memory profile' })
  ).toBeVisible()
  await page
    .getByTestId('workspace-switcher')
    .getByText('Archive', { exact: true })
    .click()
  await page
    .locator('.settings-entity-target')
    .filter({ hasText: 'Memory profile' })
    .click()
  const topic = page.locator('.memory-topics-list')
  const openEditor = () =>
    topic.getByRole('button', { name: 'Edit', exact: true }).click()
  await openEditor()
  const editor = page.getByRole('dialog', { name: 'core.md' })
  const text = editor.getByRole('textbox')
  await expect(text).toHaveValue(saved)
  await text.fill('Include the migration steps in each release note.')
  await editor.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(editor).toBeHidden()
  expect(desktop.callsOf('save_ai_profile_memory')).toEqual([
    {
      profileId: profile.id,
      file: 'core.md',
      content: 'Include the migration steps in each release note.',
      expectedContent: 'Write release notes in plain language.',
    },
  ])
  await openEditor()
  await expect(text).toHaveValue(
    'Include the migration steps in each release note.'
  )

  await text.fill('My unsaved memory draft')
  saved = 'A concurrent memory edit'
  await editor.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText(/Memory changed on disk/)).toBeVisible()
  await expect(editor).toBeVisible()
  await expect(text).toHaveValue('My unsaved memory draft')
  expect(saved).toBe('A concurrent memory edit')
})
