import { needsSpaceBetween } from '../text/word-spacing'

/** How long a dictation inserted into a window still continues the next one */
export const VOICE_INSERT_CONTINUATION_MS = 2 * 60_000

export interface VoiceInsertSpacingDependencies {
  now: () => number
}

/**
 * Separates dictations inserted one after another into the same window, so the
 * second does not stick to the first: `Hello.` then `How are you` gives `Hello.
 * How are you`. Tyco cannot read what is around the caret of another
 * application, so the next dictation is taken to continue the last one when it
 * goes to the same window soon after it. Only the end of the last dictation is
 * kept, never its text: whether it ended with whitespace or punctuation.
 */
export function createVoiceInsertSpacing(deps: VoiceInsertSpacingDependencies) {
  let last: { windowId: string; tail: string; at: number } | null = null

  return {
    /** The text to insert into `windowId`, with a space before it if needed */
    textToInsert(windowId: string | null | undefined, text: string): string {
      const previous = last
      if (
        !previous ||
        !windowId ||
        previous.windowId !== windowId ||
        deps.now() - previous.at > VOICE_INSERT_CONTINUATION_MS
      )
        return text
      return needsSpaceBetween(previous.tail, text) ? ` ${text}` : text
    },
    /** Notes a dictation inserted into `windowId`; an unknown window ends it */
    remember(windowId: string | null | undefined, inserted: string) {
      last =
        windowId && inserted
          ? { windowId, tail: inserted.slice(-2), at: deps.now() }
          : null
    },
  }
}

export type VoiceInsertSpacing = ReturnType<typeof createVoiceInsertSpacing>
