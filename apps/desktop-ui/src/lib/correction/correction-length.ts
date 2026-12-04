import { APP_CONFIG } from '@tyco/shared'

/**
 * Whether a text is long enough to send for correction. The one rule of every
 * correction: the action menu, the quick input, live correction and the
 * selection hotkey. Characters are counted, not UTF-16 units
 */
export const isLongEnoughForCorrection = (
  text: string,
  minLength: number = APP_CONFIG.minCorrectionLength
): boolean => [...text.trim()].length >= minLength
