import { DEFAULT_SUBMIT_KEY, SUBMIT_KEYS, type SubmitKey } from '@tyco/shared'

export interface InputKeyEvent {
  code?: string
  key?: string
  shiftKey?: boolean
  altKey?: boolean
  ctrlKey?: boolean
  metaKey?: boolean
  isComposing?: boolean
}

/**
 * What a key does in a multi-line input. `actions` is Shift+Space in quick
 * input; the other inputs leave it to the browser
 */
export type InputKeyAction = 'submit' | 'newline' | 'actions' | 'cancel'

export function resolveSubmitKey(saved: unknown): SubmitKey {
  return SUBMIT_KEYS.includes(saved as SubmitKey)
    ? (saved as SubmitKey)
    : DEFAULT_SUBMIT_KEY
}

/** The submit key is written as a shortcut already */
export function submitShortcut(submitKey: SubmitKey): string {
  return submitKey
}

export function newlineShortcut(): string {
  return 'Shift+Enter'
}

const isEnter = (event: InputKeyEvent) =>
  event.code === 'Enter' ||
  event.code === 'NumpadEnter' ||
  event.key === 'Enter'

const onlyCtrl = (event: InputKeyEvent) =>
  Boolean(event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey

const noModifiers = (event: InputKeyEvent) =>
  !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey

/** Ctrl+Enter, or Cmd+Enter on macOS. */
export function isCtrlEnter(event: InputKeyEvent): boolean {
  return isEnter(event) && !event.isComposing && onlyCtrl(event)
}

/** Ctrl+Shift+Enter, or Cmd+Shift+Enter on macOS. */
export function isCtrlShiftEnter(event: InputKeyEvent): boolean {
  return (
    isEnter(event) &&
    !event.isComposing &&
    Boolean(event.ctrlKey || event.metaKey) &&
    Boolean(event.shiftKey) &&
    !event.altKey
  )
}

/** Shift+Space with no other modifier. */
export function isShiftSpace(event: InputKeyEvent): boolean {
  return (
    event.code === 'Space' &&
    !event.isComposing &&
    Boolean(event.shiftKey) &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey
  )
}

/**
 * Checks whether an event represents a shortcut to close the window (Ctrl+W or
 * Cmd+W on macOS), regardless of active keyboard layout (e.g. Cyrillic KeyW).
 */
export function isCloseWindowEvent(event: InputKeyEvent): boolean {
  if (event.isComposing || !onlyCtrl(event)) return false
  if (event.key && /^[a-z]$/i.test(event.key)) {
    return event.key.toLowerCase() === 'w'
  }
  return event.code === 'KeyW'
}

/**
 * Checks whether an event represents a shortcut to quit the application (Ctrl+Q
 * or Cmd+Q on macOS), regardless of active keyboard layout (e.g. Cyrillic
 * KeyQ).
 */
export function isQuitEvent(event: InputKeyEvent): boolean {
  if (event.isComposing || !onlyCtrl(event)) return false
  if (event.key && /^[a-z]$/i.test(event.key)) {
    return event.key.toLowerCase() === 'q'
  }
  return event.code === 'KeyQ'
}

/**
 * Checks whether an event represents a shortcut to capture a screenshot
 * (Ctrl+Shift+S or Cmd+Shift+S on macOS), regardless of active keyboard
 * layout.
 */
export function isScreenshotShortcut(event: InputKeyEvent): boolean {
  if (event.isComposing) return false
  const isMod = Boolean(event.ctrlKey || event.metaKey)
  if (!isMod || !event.shiftKey || event.altKey) return false
  if (event.key && /^[a-z]$/i.test(event.key)) {
    return event.key.toLowerCase() === 's'
  }
  return event.code === 'KeyS'
}

export function resolveInputKeyAction(
  event: InputKeyEvent,
  submitKey: SubmitKey = DEFAULT_SUBMIT_KEY
): InputKeyAction | 'none' {
  if (event.isComposing) return 'none'
  if (event.code === 'Escape' && noModifiers(event)) return 'cancel'
  if (
    event.code === 'Space' &&
    event.shiftKey &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.metaKey
  )
    return 'actions'
  if (!isEnter(event)) return 'none'

  if (noModifiers(event)) return submitKey === 'Enter' ? 'submit' : 'newline'
  if (onlyCtrl(event)) return submitKey === 'Ctrl+Enter' ? 'submit' : 'none'
  if (event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey)
    return 'newline'
  return 'none'
}
