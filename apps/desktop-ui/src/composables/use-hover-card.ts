import { onScopeDispose, shallowRef } from 'vue'

/** The pointer rests this long on a trigger before its card opens */
export const HOVER_CARD_OPEN_DELAY_MS = 500
/** The pointer may leave for this long, e.g. to move onto the card */
export const HOVER_CARD_CLOSE_DELAY_MS = 200

export interface HoverCardTarget<Key> {
  key: Key
  anchor: HTMLElement
}

/**
 * An interactive card shown while the pointer rests on one of several triggers.
 * It opens after a delay and stays while the pointer moves onto it; with a card
 * open, another trigger shows its own at once.
 */
export function useHoverCard<Key>(
  delays = {
    openMs: HOVER_CARD_OPEN_DELAY_MS,
    closeMs: HOVER_CARD_CLOSE_DELAY_MS,
  }
) {
  const target = shallowRef<HoverCardTarget<Key> | null>(null)
  let openTimer: ReturnType<typeof setTimeout> | undefined
  let closeTimer: ReturnType<typeof setTimeout> | undefined

  function clearTimers() {
    clearTimeout(openTimer)
    clearTimeout(closeTimer)
    openTimer = closeTimer = undefined
  }

  /** The pointer entered a trigger */
  function enter(key: Key, anchor: HTMLElement) {
    clearTimers()
    if (target.value) {
      if (target.value.key !== key) target.value = { key, anchor }
      return
    }
    openTimer = setTimeout(() => {
      openTimer = undefined
      target.value = { key, anchor }
    }, delays.openMs)
  }

  /** The pointer left a trigger or the card */
  function leave() {
    clearTimeout(openTimer)
    openTimer = undefined
    if (!target.value || closeTimer) return
    closeTimer = setTimeout(() => {
      closeTimer = undefined
      target.value = null
    }, delays.closeMs)
  }

  /** The pointer is on the card: it stays open */
  function keep() {
    clearTimeout(closeTimer)
    closeTimer = undefined
  }

  function close() {
    clearTimers()
    target.value = null
  }

  onScopeDispose(clearTimers)

  return { target, enter, leave, keep, close }
}
