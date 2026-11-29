/**
 * Folds a text for matching: case, diacritics and "ё" do not matter, so "cafe"
 * finds "Café" and "елка" finds "Ёлка".
 */
export function foldSearchText(text: string): string {
  return text
    .toLocaleLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/ё/g, 'е')
}

/**
 * Whether `fields` match the `query`: every word of the query is found in one
 * of them, in any order, so "letter anna" finds "Anna, the letter is…". A
 * quoted part is matched as a whole phrase.
 */
export function createHistorySearch(query: string) {
  const terms = [...foldSearchText(query).matchAll(/"([^"]+)"|(\S+)/g)]
    .map((match) => (match[1] ?? match[2]).trim())
    .filter(Boolean)

  return {
    isEmpty: terms.length === 0,
    matches: (fields: readonly (string | undefined)[]): boolean => {
      if (!terms.length) return true
      const haystack = foldSearchText(fields.filter(Boolean).join('\n'))
      return terms.every((term) => haystack.includes(term))
    },
  }
}
