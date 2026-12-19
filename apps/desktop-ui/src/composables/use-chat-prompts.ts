import { computed, watch } from 'vue'

import {
  type ChatPromptView,
  describeChatPrompts,
} from '../lib/chat-prompts/chat-prompts'
import { useAiProfilesStore } from '../stores/ai-profiles'
import { useDesktopStore } from '../stores/desktop'

/** The prompts that can run, with the names of their profiles */
export function useChatPrompts() {
  const desktopStore = useDesktopStore()
  const aiProfilesStore = useAiProfilesStore()

  const prompts = computed(() =>
    desktopStore.userConfig.chatPrompts.items.filter(
      (prompt) => desktopStore.userConfig.isInDevelopment || !prompt.profileId
    )
  )
  watch(
    () => prompts.value.some((prompt) => prompt.profileId),
    (hasProfilePrompts) => {
      if (hasProfilePrompts) void aiProfilesStore.ensurePromptProfilesLoaded()
    },
    { immediate: true }
  )

  const views = computed<ChatPromptView[]>(() =>
    describeChatPrompts(prompts.value, {
      profiles: aiProfilesStore.profiles,
      areProfilesLoaded: aiProfilesStore.areProfilesLoaded,
      confirmedMissingProfileIds: aiProfilesStore.confirmedMissingProfileIds,
      connectedWorkspaceIds: aiProfilesStore.connectedWorkspaceIds,
    })
  )

  return {
    views,
    profileLoadError: computed(() =>
      desktopStore.userConfig.isInDevelopment
        ? aiProfilesStore.profileLoadError
        : undefined
    ),
    retryProfiles: aiProfilesStore.ensurePromptProfilesLoaded,
  }
}
