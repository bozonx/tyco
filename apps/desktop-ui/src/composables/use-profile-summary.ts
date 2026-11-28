import type { DeepReadonly } from 'vue'

import { profileCapabilities } from '../lib/ai-profiles/profile-capabilities'
import { workspaceOfRef } from '../lib/ai-profiles/profile-ref'
import { useAiProfilesStore } from '../stores/ai-profiles'
import { useDesktopStore } from '../stores/desktop'
import { usePluginChatToolsStore } from '../stores/plugin-chat-tools'
import { useI18n } from './use-i18n'
import type { AiProfile, ProfileMemoryMode } from '@tyco/shared'

export const MEMORY_MODE_ICONS: Record<ProfileMemoryMode, string> = {
  auto: 'mdi:brain',
  'read-only': 'mdi:eye-outline',
  off: 'mdi:database-off-outline',
}

const MEMORY_MODE_KEYS: Record<ProfileMemoryMode, string> = {
  auto: 'settings.profileMemoryModeAuto',
  'read-only': 'settings.profileMemoryModeReadOnly',
  off: 'settings.profileMemoryModeOff',
}

/** What a profile tab tells about its profile: workspace, abilities, memory */
export function useProfileSummary() {
  const { t } = useI18n()
  const desktopStore = useDesktopStore()
  const aiProfilesStore = useAiProfilesStore()
  const pluginChatTools = usePluginChatToolsStore()

  /** The name of an attached workspace; empty for the main one */
  function workspaceName(profileId: string): string {
    const workspaceId = workspaceOfRef(profileId)
    if (!workspaceId) return ''
    return (
      aiProfilesStore.workspaces.find(
        (workspace) => workspace.workspaceId === workspaceId
      )?.name || workspaceId
    )
  }

  function capabilitiesText(profile: DeepReadonly<AiProfile>): string {
    const workspaceId = workspaceOfRef(profile.id)
    // read only: the capabilities only look at the profile
    const parts = profileCapabilities(
      profile as AiProfile,
      desktopStore.userConfig?.tools,
      {
        pluginIds: [
          ...new Set(pluginChatTools.tools.map((tool) => tool.pluginId)),
        ],
        projectIds: (aiProfilesStore.projects ?? [])
          .filter((project) => workspaceOfRef(project.id) === workspaceId)
          .map((project) => project.id),
        commandIds: (desktopStore.userConfig?.commands ?? [])
          .filter((command) => command.isEnabled && command.description?.trim())
          .map((command) => command.id),
      }
    ).map((part) => (part.params ? t(part.key, part.params) : t(part.key)))
    return parts.length
      ? parts.join(' · ')
      : t('toolPermissions.summaryNothing')
  }

  /** The multi-line summary of a profile tab, e.g. for assistive technology */
  function tooltip(profile: DeepReadonly<AiProfile>): string {
    const memoryMode = profile.memoryMode ?? 'auto'
    const workspace = workspaceName(profile.id)
    return [
      profile.name,
      workspace ? t('nav.profileWorkspace', { name: workspace }) : '',
      t('nav.profileAbilities', { list: capabilitiesText(profile) }),
      t('nav.profileMemory', { mode: t(MEMORY_MODE_KEYS[memoryMode]) }),
    ]
      .filter(Boolean)
      .join('\n')
  }

  return {
    workspaceName,
    capabilitiesText,
    tooltip,
    memoryModeKey: MEMORY_MODE_KEYS,
  }
}
