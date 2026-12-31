import type { AiProfile } from '@tyco/shared'
import { disposePinia } from 'pinia'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { FakeDesktopError } from '../test/fake-desktop-backend'
import { loadFakeDesktop, type TestDesktop } from '../test/install-fake-desktop'
import { useAiProfilesStore } from './ai-profiles'

vi.mock('../lib/logger', () => ({ clientLogger: { error: vi.fn() } }))

/** A reply the test sends later, to reorder responses */
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

const profile = (id: string, name: string): AiProfile => ({
  id,
  name,
  memoryMode: 'auto',
  projectPermissions: {},
  createdAt: 1,
  updatedAt: 1,
})

let desktop: TestDesktop

beforeEach(async () => {
  desktop = await loadFakeDesktop()
})

afterEach(() => {
  disposePinia(desktop.pinia)
  desktop.dispose()
})

it('keeps the latest workspace lists when an older load finishes later', async () => {
  const old = deferred<AiProfile[]>()
  let profileCalls = 0
  desktop.backend.handle('list_ai_profiles', () => {
    profileCalls++
    return profileCalls === 1 ? old.promise : [profile('new', 'New')]
  })
  const store = useAiProfilesStore()
  const oldLoad = store.loadAll()
  await vi.waitFor(() => expect(profileCalls).toBe(1))
  await store.loadAll()
  old.resolve([profile('old', 'Old')])
  await oldLoad
  expect(store.profiles[0]?.id).toBe('new')
  expect(store.workspaceError).toBe('')
})

it('keeps a successful profile list when reading projects fails', async () => {
  desktop.backend.handle('list_ai_projects', () => {
    throw new FakeDesktopError({
      code: 'operationFailed',
      message: 'unavailable',
    })
  })
  desktop.backend.handle('list_ai_profiles', (): AiProfile[] => [
    profile('writer', 'Writer'),
  ])
  const store = useAiProfilesStore()
  await store.loadAll()
  expect(store.isLoaded).toBe(true)
  expect(store.areProfilesLoaded).toBe(true)
  expect(store.profiles.map(({ id }) => id)).toEqual(['writer'])
  expect(store.workspaceError).toBe('unavailable')
})

it('announces SOUL changes separately from the profile JSON revision and isolates workspaces', async () => {
  const { DESKTOP_EVENTS } = await import('@tyco/shared')
  const store = useAiProfilesStore()
  await store.loadAll()
  await desktop.emit(DESKTOP_EVENTS.STORAGE_CHANGED, {
    paths: [],
    workspaceChanges: [
      { workspaceId: 'work', path: 'profiles/writer/SOUL.md' },
    ],
  })
  await vi.waitFor(() =>
    expect(store.profileStorageRevisions['work:writer']).toBe(1)
  )
  expect(store.profileStorageRevisions.writer).toBeUndefined()
  await desktop.emit(DESKTOP_EVENTS.STORAGE_CHANGED, {
    paths: [],
    workspaceChanges: [{ workspaceId: '', path: 'profiles/writer/SOUL.md' }],
  })
  await vi.waitFor(() => expect(store.profileStorageRevisions.writer).toBe(1))
})

it('refreshes workspace lists when another window changes the attached workspaces', async () => {
  const listProfiles = vi.fn(() => [profile('work:writer', 'Writer')])
  desktop.backend.handle('list_ai_profiles', listProfiles)
  const store = useAiProfilesStore()

  desktop.setUserConfig({
    aiVaults: { attached: [{ path: '/work', vaultId: 'work' }] },
  })

  await vi.waitFor(() => expect(store.profiles[0]?.id).toBe('work:writer'))
  expect(listProfiles).toHaveBeenCalledOnce()
})

it('keeps the original profile after a refused move and reloads the new reference on retry', async () => {
  const original = profile('writer', 'Writer')
  const moved = profile('work:writer-copy', 'Writer')
  let stored = original
  let refuseMove = true
  desktop.backend.handle('list_ai_profiles', (): AiProfile[] => [stored])
  desktop.backend.handle('move_ai_profile', () => {
    if (refuseMove) {
      throw new FakeDesktopError({
        code: 'operationFailed',
        message: 'Destination is unavailable',
      })
    }
    stored = moved
    return { id: moved.id }
  })
  const store = useAiProfilesStore()
  await store.loadAll()

  await expect(store.moveProfile(original.id, 'work')).rejects.toThrow(
    'Destination is unavailable'
  )
  expect(store.profiles.map(({ id }) => id)).toEqual([original.id])

  refuseMove = false
  await expect(store.moveProfile(original.id, 'work')).resolves.toBe(moved.id)
  expect(store.profiles.map(({ id }) => id)).toEqual([moved.id])
  expect(desktop.backend.callsOf('move_ai_profile')).toEqual([
    { id: original.id, workspaceId: 'work' },
    { id: original.id, workspaceId: 'work' },
  ])
})

it('refreshes profile grants after deleting a project through IPC', async () => {
  const project = {
    id: 'work:docs',
    name: 'Docs',
    isExternal: false,
    createdAt: 1,
    updatedAt: 1,
  }
  let isDeleted = false
  desktop.backend.handle('list_ai_projects', () => (isDeleted ? [] : [project]))
  desktop.backend.handle('list_ai_profiles', (): AiProfile[] => [
    {
      ...profile('work:writer', 'Writer'),
      projectPermissions: isDeleted
        ? {}
        : { 'work:docs': { read: 'allow', write: 'ask', delete: 'deny' } },
    },
  ])
  desktop.backend.handle('delete_ai_project', () => {
    isDeleted = true
  })
  const store = useAiProfilesStore()
  await store.loadAll()

  expect(store.profiles[0]?.projectPermissions).toHaveProperty('work:docs')
  await store.deleteProject(project.id)
  expect(desktop.backend.callsOf('delete_ai_project')).toEqual([
    { id: project.id },
  ])
  expect(store.projects).toEqual([])
  expect(store.profiles[0]?.projectPermissions).toEqual({})
})

it('retains the previous folder after a failed relink and retries with the same revision', async () => {
  const project = {
    id: 'work:docs',
    name: 'Docs',
    isExternal: true,
    targetPath: '/old',
    revision: 'r1',
    createdAt: 1,
    updatedAt: 1,
  }
  desktop.backend.handle('list_ai_projects', () => [project])
  desktop.backend.handle('pick_directory', () => '/new')
  let shouldFail = true
  desktop.backend.handle('save_ai_project', () => {
    if (shouldFail) {
      throw new FakeDesktopError({
        code: 'operationFailed',
        message: 'Folder unavailable',
      })
    }
    return 'r2'
  })

  const store = useAiProfilesStore()
  await store.loadAll()
  await expect(store.setProjectFolder(project.id)).rejects.toThrow(
    'Folder unavailable'
  )
  expect(store.getProject(project.id)).toMatchObject({
    targetPath: '/old',
    revision: 'r1',
  })

  shouldFail = false
  await expect(store.setProjectFolder(project.id)).resolves.toBe(true)
  expect(store.getProject(project.id)).toMatchObject({
    targetPath: '/new',
    revision: 'r2',
  })
  expect(desktop.backend.callsOf('save_ai_project')).toEqual(
    Array.from({ length: 2 }, () =>
      expect.objectContaining({
        project: expect.objectContaining({
          id: project.id,
          targetPath: '/new',
        }),
        expectedRevision: 'r1',
      })
    )
  )
})

it('refreshes profiles with matching local IDs as a workspace is attached, relinked and detached', async () => {
  let attached: import('@tyco/shared').WorkspaceInfo | undefined
  const work = {
    workspaceId: 'work',
    name: 'Work',
    path: '/work',
    isMain: false,
    status: 'connected' as const,
    isWritableByOthers: false,
    chatHistory: {},
  }
  desktop.backend.handle('list_ai_workspaces', () =>
    attached ? [attached] : []
  )
  desktop.backend.handle('list_ai_profiles', () => [
    profile('writer', 'Local writer'),
    ...(attached ? [profile('work:writer', 'Work writer')] : []),
  ])
  desktop.backend.handle('attach_ai_workspace', ({ path }) => {
    attached = { ...work, path }
    return attached
  })
  desktop.backend.handle('relink_ai_workspace', ({ path }) => {
    attached = { ...work, path }
    return attached
  })
  desktop.backend.handle('detach_ai_workspace', () => {
    attached = undefined
  })
  const store = useAiProfilesStore()
  await store.loadAll()

  await store.attachWorkspace('/work', 'Work')
  expect(store.getProfile('writer')?.name).toBe('Local writer')
  expect(store.getProfile('work:writer')?.name).toBe('Work writer')

  await store.relinkWorkspace('work', '/restored')
  expect(store.workspaces[0]?.path).toBe('/restored')
  expect(store.getProfile('work:writer')?.name).toBe('Work writer')

  await store.detachWorkspace('work')
  expect(store.getProfile('writer')?.name).toBe('Local writer')
  expect(store.getProfile('work:writer')).toBeUndefined()
  expect(desktop.backend.callsOf('detach_ai_workspace')).toEqual([
    { workspaceId: 'work' },
  ])
})
