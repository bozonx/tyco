import { moveItem } from '../sortable/sortable-list'

const nameCollator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: 'base',
})

/** Profiles and projects by name, then by reference for equal names */
export function sortByName<
  T extends { readonly id: string; readonly name: string },
>(items: readonly T[]): T[] {
  return [...items].sort(
    (a, b) =>
      nameCollator.compare(a.name.trim(), b.name.trim()) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  )
}

/**
 * The profile tabs in the order the user gave them; profiles the order does not
 * name yet come last, in their own order
 */
export function orderProfileTabs<T extends { readonly id: string }>(
  profiles: readonly T[],
  order: readonly string[] | undefined
): T[] {
  const rank = new Map<string, number>()
  for (const id of order ?? []) if (!rank.has(id)) rank.set(id, rank.size)
  const unranked = rank.size
  return profiles
    .map((profile, index) => ({
      profile,
      key: rank.get(profile.id) ?? unranked + index,
    }))
    .sort((a, b) => a.key - b.key)
    .map(({ profile }) => profile)
}

/**
 * The order to keep after a tab moved from one place among the shown tabs to
 * another. References not shown keep their places, e.g. the profiles of a
 * workspace not connected now, unless `isGone` says they no longer exist
 */
export function moveProfileTab(
  order: readonly string[] | undefined,
  shownIds: readonly string[],
  from: number,
  to: number,
  isGone: (id: string) => boolean = () => false
): string[] {
  const shown = new Set(shownIds)
  const full = [...new Set(order ?? [])].filter(
    (id) => shown.has(id) || !isGone(id)
  )
  for (const id of shownIds) if (!full.includes(id)) full.push(id)
  const moved = moveItem(
    full.filter((id) => shown.has(id)),
    from,
    to
  )
  let next = 0
  return full.map((id) => (shown.has(id) ? moved[next++]! : id))
}
