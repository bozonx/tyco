import {
  DESKTOP_EVENTS,
  type ProjectTransferPreview,
  type WorkspaceChatHistory,
  type WorkspaceFolder,
  type WorkspaceInfo,
} from '@tyco/shared'

import { clientLogger } from '../lib/logger'
import {
  configProfileKey,
  joinRef,
  splitRef,
  workspaceOfRef,
} from '../lib/ai-profiles/profile-ref'
import { defineStore } from 'pinia'
import { computed, onScopeDispose, readonly, ref, watch } from 'vue'
import { desktopClient } from '../lib/desktop/client'

import { describeError } from '../lib/errors/describe-error'
import { translate } from '../lib/i18n'
import { createAiProfilesModel } from '../lib/ai-profiles/ai-profiles-model'
import {
  moveProfileTab,
  orderProfileTabs,
  sortByName,
} from '../lib/ai-profiles/entity-order'
import {
  createAiProjectsModel,
  type ProjectForm,
} from '../lib/ai-profiles/ai-projects-model'
import { createProfileChatsModel } from '../lib/ai-profiles/profile-chats'
import { createIpcChatSessionStorageDriver } from '../lib/chat/chat-session-storage'
import { resultOrThrow } from '../lib/ipc/ipc-model'
import { moveItem } from '../lib/sortable/sortable-list'
import { useDesktopStore } from './desktop'
import { useIpcStore } from './ipc'

export const useAiProfilesStore = defineStore('ai-profiles', () => {
  const ipcStore = useIpcStore()
  const call = ipcStore.call
  const desktopStore = useDesktopStore()

  const profilesModel = createAiProfilesModel({
    reportError: (error) =>
      clientLogger.error('Could not save AI profile', error, 'ai-profiles'),
    listProfiles: async () => resultOrThrow(await call('list_ai_profiles')),
    getProfile: async (id) =>
      resultOrThrow(await call('get_ai_profile', { id })),
    createProfile: async (profile, soul) =>
      resultOrThrow(await call('create_ai_profile', { profile, soul })),
    saveProfile: async (profile, expectedRevision) =>
      resultOrThrow(
        await call('save_ai_profile', { profile, expectedRevision })
      ),
    deleteProfile: async (id) => {
      resultOrThrow(await call('delete_ai_profile', { id }))
    },
    readSoul: async (id) =>
      resultOrThrow(await call('read_ai_profile_soul', { id })),
  })

  /** `SOUL.md` of the profile with its revision, empty for no file */
  const readSoulWithRevision = async (id: string) =>
    resultOrThrow(await call('read_ai_profile_soul', { id }))

  /** Writes `SOUL.md` over the file of `expectedRevision`; the new revision */
  const writeSoul = async (
    id: string,
    content: string,
    expectedRevision?: string
  ): Promise<string> =>
    resultOrThrow(
      await call('write_ai_profile_soul', { id, content, expectedRevision })
    )

  const projectsModel = createAiProjectsModel({
    listProjects: async () => resultOrThrow(await call('list_ai_projects')),
    createProject: async (project, profileId) =>
      resultOrThrow(await call('create_ai_project', { project, profileId })),
    saveProject: async (project, expectedRevision) =>
      resultOrThrow(
        await call('save_ai_project', { project, expectedRevision })
      ),
    convertProject: async (id, options, expectedRevision) =>
      resultOrThrow(
        await call('convert_ai_project', {
          id,
          targetPath: options.targetPath,
          transferFiles: options.transferFiles,
          trashSource: options.trashSource,
          expectedRevision,
        })
      ),
    deleteProject: async (id) => {
      resultOrThrow(await call('delete_ai_project', { id }))
    },
    pickExternalFolder: async () => resultOrThrow(await call('pick_directory')),
  })

  /** The main workspace and the attached ones of this device */
  const workspaces = ref<WorkspaceInfo[]>([])
  const areWorkspacesLoaded = ref(false)
  /** The attached workspaces that are there now, or undefined until loaded */
  const connectedWorkspaceIds = computed<string[] | undefined>(() =>
    areWorkspacesLoaded.value
      ? workspaces.value
          .filter(
            (workspace) => !workspace.isMain && workspace.status === 'connected'
          )
          .map((workspace) => workspace.workspaceId)
      : undefined
  )
  /** Why profiles or projects could not be read. */
  const workspaceError = ref('')
  const profileLoadError = ref('')
  const isLoaded = ref(false)
  const areProfilesLoaded = ref(false)
  const confirmedMissingProfileIds = ref<ReadonlySet<string>>(new Set())
  const promptProfileIds = computed(() => [
    ...new Set(
      desktopStore.userConfig.chatPrompts.items
        .filter(({ profileId, rule }) => profileId && rule.trim())
        .map(configProfileKey)
    ),
  ])

  let loadRequest = 0
  let pendingLoad: Promise<void> | undefined
  const readAll = async (request: number): Promise<void> => {
    const isCurrent = () => request === loadRequest
    const [profiles, projects, availableWorkspaces] = await Promise.allSettled([
      profilesModel.loadProfiles(isCurrent),
      projectsModel.loadProjects(isCurrent),
      call('list_ai_workspaces').then((result) => resultOrThrow(result)),
    ])
    if (!isCurrent()) return

    if (projects.status === 'rejected') projectsModel.projects.value = []

    areWorkspacesLoaded.value = availableWorkspaces.status === 'fulfilled'
    if (availableWorkspaces.status === 'fulfilled') {
      workspaces.value = availableWorkspaces.value
    } else {
      clientLogger.error(
        'Could not list AI workspaces',
        availableWorkspaces.reason,
        'ai-profiles'
      )
    }

    // Listing skips unreadable entries. Confirm an absent reference before
    // letting its prompt run outside the profile.
    const profileListIsCurrent =
      profiles.status === 'fulfilled' && profiles.value
    const knownIds = new Set(profilesModel.profiles.value.map(({ id }) => id))
    const connectedIds = new Set(
      availableWorkspaces.status === 'fulfilled'
        ? availableWorkspaces.value
            .filter(({ status }) => status === 'connected')
            .map(({ workspaceId }) => workspaceId)
        : []
    )
    const missingIds = new Set<string>()
    let lookupError = ''
    if (profileListIsCurrent) {
      await Promise.all(
        promptProfileIds.value
          .filter(
            (id) =>
              connectedIds.has(splitRef(id).workspaceId) && !knownIds.has(id)
          )
          .map(async (id) => {
            const result = await call('get_ai_profile', { id })
            if (!result.success) {
              if (result.errorCode === 'notFound') missingIds.add(id)
              else lookupError = result.error
            }
          })
      )
    }
    if (!isCurrent()) return

    areProfilesLoaded.value = profileListIsCurrent
    confirmedMissingProfileIds.value = missingIds
    const failure = [profiles, projects].find(
      (result) => result.status === 'rejected'
    )
    workspaceError.value = failure
      ? describeError(failure.reason, translate)
      : ''
    const profileFailure = [profiles, availableWorkspaces].find(
      (result) => result.status === 'rejected'
    )
    profileLoadError.value = profileFailure
      ? describeError(profileFailure.reason, translate)
      : lookupError
    isLoaded.value = true
  }

  /** Reads the workspace anew; a load started later wins. */
  const loadAll = (): Promise<void> => {
    const request = ++loadRequest
    areProfilesLoaded.value = false
    profileLoadError.value = ''
    pendingLoad = readAll(request).finally(() => {
      if (request === loadRequest) pendingLoad = undefined
    })
    return pendingLoad
  }

  const ensurePromptProfilesLoaded = async (): Promise<void> => {
    if (
      !pendingLoad &&
      (!areProfilesLoaded.value ||
        !areWorkspacesLoaded.value ||
        profileLoadError.value)
    )
      void loadAll()
    while (pendingLoad) await pendingLoad
  }

  watch(promptProfileIds, (ids, previous) => {
    if (ids.some((id) => !previous.includes(id))) void loadAll()
  })

  const profileStorageRevisions = ref<Record<string, number>>({})
  let disposed = false
  let stopStorageListening: (() => void) | undefined
  if (desktopClient.isAvailable()) {
    void desktopClient
      .listen(DESKTOP_EVENTS.STORAGE_CHANGED, ({ workspaceChanges }) => {
        for (const change of workspaceChanges) {
          const match = /^profiles\/([^/]+)\/(profile\.json|SOUL\.md)$/.exec(
            change.path
          )
          if (match) {
            const key = joinRef(change.workspaceId, match[1]!)
            profileStorageRevisions.value[key] =
              (profileStorageRevisions.value[key] ?? 0) + 1
          }
        }
        if (workspaceChanges.length) void loadAll()
      })
      .then((stop) => {
        if (disposed) stop()
        else stopStorageListening = stop
      })
      .catch((error) =>
        clientLogger.error(
          'Could not follow workspace changes',
          error,
          'ai-profiles'
        )
      )
  }
  // workspaces attached or removed, here or in another window
  watch(
    () => JSON.stringify(desktopStore.userConfig?.aiVaults?.attached ?? []),
    (attached, previous) => {
      if (attached !== previous) void loadAll()
    }
  )
  onScopeDispose(() => {
    disposed = true
    stopStorageListening?.()
    loadRequest += 1
  })

  const openWorkspaceDir = async (
    profileId?: string,
    workspaceId?: string
  ): Promise<void> => {
    resultOrThrow(
      await call('open_ai_workspace_location', { profileId, workspaceId })
    )
  }

  /** Shows the folder of a project on this device in the file manager */
  const openProjectFolder = async (projectId: string): Promise<void> => {
    resultOrThrow(await call('open_ai_project_location', { id: projectId }))
  }

  /**
   * What converting a project would transfer; `targetPath` is the folder an
   * internal project would get
   */
  const inspectProjectTransfer = async (
    projectId: string,
    targetPath?: string
  ): Promise<ProjectTransferPreview> =>
    resultOrThrow(
      await call('inspect_ai_project_transfer', { id: projectId, targetPath })
    )

  /** What a folder holds as a workspace to attach */
  const inspectWorkspaceFolder = async (
    path: string
  ): Promise<WorkspaceFolder> =>
    resultOrThrow(await call('inspect_ai_workspace_folder', { path }))

  /** Changes the workspaces of this device, then reads everything anew */
  const changeWorkspaces = async (change: () => Promise<unknown>) => {
    await change()
    await loadAll()
  }
  const attachWorkspace = (path: string, name: string) =>
    changeWorkspaces(async () =>
      resultOrThrow(await call('attach_ai_workspace', { path, name }))
    )
  const relinkWorkspace = (workspaceId: string, path: string) =>
    changeWorkspaces(async () =>
      resultOrThrow(await call('relink_ai_workspace', { workspaceId, path }))
    )
  const detachWorkspace = (workspaceId: string) =>
    changeWorkspaces(async () =>
      resultOrThrow(await call('detach_ai_workspace', { workspaceId }))
    )
  const renameWorkspace = (workspaceId: string, name: string) =>
    changeWorkspaces(async () =>
      resultOrThrow(await call('rename_ai_workspace', { workspaceId, name }))
    )

  /** The chat history settings of the workspace of a profile reference */
  const workspaceChatHistoryOf = (
    profileId: string | null | undefined
  ): WorkspaceChatHistory | undefined =>
    profileId
      ? workspaces.value.find(
          (workspace) => workspace.workspaceId === workspaceOfRef(profileId)
        )?.chatHistory
      : undefined

  /** Stores how the chats of a workspace's profiles are kept, on every device */
  const setWorkspaceChatHistory = async (
    workspaceId: string,
    chatHistory: WorkspaceChatHistory
  ) => {
    resultOrThrow(
      await call('set_ai_workspace_chat_history', { workspaceId, chatHistory })
    )
    await loadAll()
  }

  /**
   * Moves a profile to another workspace; the backend points the settings that
   * name it to where it landed. Returns its new reference
   */
  const moveProfile = async (
    id: string,
    workspaceId: string
  ): Promise<string> => {
    const moved = resultOrThrow(
      await call('move_ai_profile', { id, workspaceId })
    )
    await loadAll()
    return moved.id
  }

  /** Moves a project to another workspace. Returns its new reference */
  const moveProject = async (
    id: string,
    workspaceId: string
  ): Promise<string> => {
    const moved = resultOrThrow(
      await call('move_ai_project', { id, workspaceId })
    )
    await loadAll()
    return moved.id
  }

  /** How many chats removing the profile `id` removes with it */
  const countChats = async (id: string): Promise<number> =>
    (await createIpcChatSessionStorageDriver(ipcStore, id).listChats()).length

  /** The chats of the profiles of all workspaces, or of one */
  const profileChats = createProfileChatsModel({
    listProfileIds: () => profilesModel.profiles.value.map(({ id }) => id),
    storageFor: (id) => createIpcChatSessionStorageDriver(ipcStore, id),
  })

  const profileIdsOf = (workspaceId: string) =>
    profilesModel.profiles.value
      .map(({ id }) => id)
      .filter((id) => workspaceOfRef(id) === workspaceId)

  /** Removing a project removes the profiles' permissions for it as well */
  const deleteProject = async (id: string): Promise<void> => {
    await projectsModel.deleteProject(id)
    await profilesModel.loadProfiles()
  }

  const listMemoryTopics = async (profileId: string) =>
    resultOrThrow(await call('list_ai_profile_memory_topics', { profileId }))

  /** Reads a memory file for the user, not as a read of the model */
  const readMemory = async (profileId: string, file: string) =>
    resultOrThrow(await call('peek_ai_profile_memory', { profileId, file }))

  /**
   * Stores a memory file the user edited; with `expectedContent` only over the
   * file as it was opened, failing with `staleRevision` otherwise
   */
  const writeMemory = async (
    profileId: string,
    file: string,
    content: string,
    expectedContent?: string
  ) => {
    resultOrThrow(
      await call('save_ai_profile_memory', {
        profileId,
        file,
        content,
        expectedContent,
      })
    )
  }

  /** Stores the compacted text of a memory file made from `expectedContent` */
  const writeCompactedMemory = async (
    profileId: string,
    file: string,
    content: string,
    expectedContent: string
  ) => {
    resultOrThrow(
      await call('save_compacted_ai_profile_memory', {
        profileId,
        file,
        content,
        expectedContent,
      })
    )
  }

  /** The files of the memory journal, the newest month first */
  const listMemoryJournal = async (profileId: string) =>
    resultOrThrow(await call('list_ai_profile_memory_journal', { profileId }))

  /** The latest changes of the memory, the newest first */
  const listMemoryChanges = async (profileId: string, limit: number) =>
    resultOrThrow(
      await call('list_ai_profile_memory_changes', { profileId, limit })
    )

  /** Opens a journal file in the system text editor */
  const openMemoryJournal = async (profileId: string, file: string) => {
    resultOrThrow(
      await call('open_ai_profile_memory_journal', { profileId, file })
    )
  }

  /** Deletes the memory journal; the memory stays */
  const deleteMemoryJournal = async (profileId: string) => {
    resultOrThrow(await call('delete_ai_profile_memory_journal', { profileId }))
  }

  /** Deletes one memory file; `core.md` is reset instead */
  const deleteMemoryFile = async (profileId: string, file: string) => {
    resultOrThrow(
      await call('delete_ai_profile_memory_file', { profileId, file })
    )
  }

  const undoMemory = async (
    profileId: string,
    file: string,
    chatId?: string | null
  ) =>
    resultOrThrow(
      await call('undo_ai_profile_memory', { profileId, file, chatId })
    )

  /** Profiles and projects by name everywhere but in the tabs */
  const profiles = computed(() => sortByName(profilesModel.profiles.value))
  const projects = computed(() => sortByName(projectsModel.projects.value))
  /** The profile tabs in the order the user dragged them into */
  const profileTabs = computed(() =>
    orderProfileTabs(
      profiles.value,
      desktopStore.userConfig?.aiVaults?.profileTabOrder
    )
  )
  const moveProfileTabTo = async (from: number, to: number) => {
    const aiVaults = desktopStore.userConfig.aiVaults
    const connected = new Set(['', ...(connectedWorkspaceIds.value ?? [])])
    const response = await desktopStore.updateUserConfig({
      aiVaults: {
        ...aiVaults,
        profileTabOrder: moveProfileTab(
          aiVaults?.profileTabOrder,
          profileTabs.value.map((profile) => profile.id),
          from,
          to,
          // a profile of a connected workspace that is not listed was removed
          (id) => connected.has(workspaceOfRef(id))
        ),
      },
    })
    if (!response.success)
      clientLogger.error(
        'Could not save the order of the profile tabs',
        response.error,
        'ai-profiles'
      )
    return response.success
  }
  /** Moves an attached workspace; the main one always stays first */
  const moveAttachedWorkspace = async (from: number, to: number) => {
    const aiVaults = desktopStore.userConfig.aiVaults
    const shown = moveItem(
      workspaces.value
        .filter((workspace) => !workspace.isMain)
        .map((workspace) => workspace.workspaceId),
      from,
      to
    )
    // entries the list does not show keep their place at the end
    const rank = (vaultId: string) => {
      const index = shown.indexOf(vaultId)
      return index < 0 ? shown.length : index
    }
    const attached = [...aiVaults.attached].sort(
      (a, b) => rank(a.vaultId) - rank(b.vaultId)
    )
    const response = await desktopStore.updateUserConfig({
      aiVaults: { ...aiVaults, attached },
    })
    if (!response.success)
      clientLogger.error(
        'Could not save the order of the workspaces',
        response.error,
        'ai-profiles'
      )
    return response.success
  }

  return {
    profiles,
    projects,
    profileTabs,
    moveProfileTab: moveProfileTabTo,
    moveAttachedWorkspace,
    workspaceError: readonly(workspaceError),
    /** Gives an external project its folder on this device */
    setProjectFolder: async (id: string): Promise<boolean> => {
      const project = projectsModel.getProject(id)
      const folder = await projectsModel.pickExternalFolder()
      if (!project || !folder) return false
      await projectsModel.saveProject({ ...project, targetPath: folder })
      return true
    },
    isLoaded: readonly(isLoaded),
    areProfilesLoaded: readonly(areProfilesLoaded),
    confirmedMissingProfileIds: readonly(confirmedMissingProfileIds),
    profileLoadError: readonly(profileLoadError),
    ensurePromptProfilesLoaded,
    loadAll,
    openWorkspaceDir,
    openProjectFolder,
    inspectProjectTransfer,
    workspaces: readonly(workspaces),
    connectedWorkspaceIds,
    inspectWorkspaceFolder,
    attachWorkspace,
    relinkWorkspace,
    detachWorkspace,
    renameWorkspace,
    setWorkspaceChatHistory,
    workspaceChatHistoryOf,
    moveProfile,
    moveProject,
    pickFolder: projectsModel.pickExternalFolder,
    // Profiles
    getProfile: profilesModel.getProfile,
    createProfile: profilesModel.createProfile,
    updateProfile: profilesModel.updateProfile,
    refreshProfile: profilesModel.refreshProfile,
    duplicateProfile: profilesModel.duplicateProfile,
    deleteProfile: profilesModel.deleteProfile,
    countChats,
    countAllProfileChats: () => profileChats.countAll(),
    clearAllProfileChats: () => profileChats.clearAll(),
    countWorkspaceChats: (workspaceId: string) =>
      profileChats.countAll(profileIdsOf(workspaceId)),
    clearWorkspaceChats: (workspaceId: string) =>
      profileChats.clearAll(profileIdsOf(workspaceId)),
    setProjectAccess: profilesModel.setProjectAccess,
    readSoul: profilesModel.readSoul,
    readSoulWithRevision,
    writeSoul,
    profileStorageRevisions: readonly(profileStorageRevisions),
    profileConflicts: readonly(profilesModel.conflicts),
    resolveProfileConflict: profilesModel.resolveConflict,
    // Memory
    listMemoryTopics,
    readMemory,
    writeMemory,
    deleteMemoryFile,
    writeCompactedMemory,
    listMemoryJournal,
    listMemoryChanges,
    openMemoryJournal,
    deleteMemoryJournal,
    undoMemory,
    // Projects
    getProject: projectsModel.getProject,
    createProject: projectsModel.createProject,
    async createProfileProject(profileId: string, data: ProjectForm) {
      const project = await projectsModel.createProject({
        ...data,
        profileId,
        workspaceId: workspaceOfRef(profileId),
      })
      await loadAll()
      return project
    },
    saveProject: projectsModel.saveProject,
    convertProject: projectsModel.convertProject,
    projectConflicts: readonly(projectsModel.conflicts),
    resolveProjectConflict: projectsModel.resolveConflict,
    deleteProject,
  }
})
