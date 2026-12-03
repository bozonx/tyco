/** Recognizable syntax and numeric tokens that a correction should preserve. */
export function protectedTextTokens(text: string): string[] {
  return (
    text
      .match(
        /```[\s\S]*?```|`[^`]*`|\b(?:sudo|pnpm|npm|yarn|git|cargo|python|python3|node|curl|docker)\s+[^\n.!?]+|<\/?[A-Za-z][^<>\n]*>|(?:^|\s)\S*(?:[/\\_=]|--|\.[a-zA-Z])\S*|[+−-]?\d+(?:[.,]\d+)*|\b[a-z]+[A-Z][a-zA-Z]*\b/g
      )
      ?.map((token) => {
        const trimmed = token.trimStart()
        return /^(?:https?:\/\/|www\.)/i.test(trimmed)
          ? trimmed.replace(/[.,]$/, '')
          : trimmed
      }) ?? []
  )
}
