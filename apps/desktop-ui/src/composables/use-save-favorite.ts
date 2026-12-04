import { onUnmounted, readonly, ref } from 'vue'

import { addFavorite } from '../lib/favorites/favorites-model'
import { useDesktopStore } from '../stores/desktop'
import useToast from './use-toast'

/** How long the button shows that the text was saved */
const SAVED_MARK_MS = 1500

/**
 * Saves a text as a favorite from a button. A press while the previous save is
 * in flight is ignored: the duplicate check could not see that favorite yet
 */
export function useSaveFavorite() {
  const desktopStore = useDesktopStore()
  const { toastKey, toastError } = useToast()
  const isSavedAsFavorite = ref(false)
  let isSaving = false
  let savedTimer: ReturnType<typeof setTimeout> | undefined

  async function saveFavorite(text: string) {
    if (isSaving) return
    const result = addFavorite(
      desktopStore.savedUserConfig.favorites.items,
      text
    )
    if (!result.success) {
      if (result.reason === 'duplicate')
        toastKey('toast.favoriteAlreadyExists', 'warn')
      return
    }
    isSaving = true
    try {
      const response = await desktopStore.updateUserConfig({
        favorites: { items: result.items },
      })
      if (!response.success) {
        toastError(response.error)
        return
      }
    } finally {
      isSaving = false
    }
    isSavedAsFavorite.value = true
    clearTimeout(savedTimer)
    savedTimer = setTimeout(() => {
      isSavedAsFavorite.value = false
    }, SAVED_MARK_MS)
  }

  onUnmounted(() => clearTimeout(savedTimer))

  return { isSavedAsFavorite: readonly(isSavedAsFavorite), saveFavorite }
}
