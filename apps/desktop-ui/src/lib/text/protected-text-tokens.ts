/**
 * Recognizable syntax and numeric tokens that a correction should preserve.
 * Commands named by common words (node, python, docker) count only at the start
 * of a line, so prose that mentions them stays correctable; a dot before a
 * capital letter is a missing space after a sentence, not a file name.
 */
export function protectedTextTokens(text: string): string[] {
  return (
    text
      .match(
        /```[\s\S]*?```|`[^`]*`|\b(?:sudo|pnpm|npm|yarn|git|cargo|python3|curl)\s+[^\n.!?]+|^[\t ]*(?:python|node|docker)\s+[^\n.!?]+|<\/?[A-Za-z][^<>\n]*>|(?:^|\s)\S*(?:[/\\_=]|--|\.[a-z])\S*|[+−-]?\d+(?:[.,]\d+)*|\b[a-z]+[A-Z][a-zA-Z]*\b/gm
      )
      ?.map((token) => {
        const trimmed = token.trimStart()
        // the punctuation after a path or link belongs to the sentence
        return /^[`<]/.test(trimmed)
          ? trimmed
          : trimmed.replace(/[.,;:!?]+$/, '')
      }) ?? []
  )
}
