// Which tournaments a search-box query's players have played in, for
// narrowing the tournament dropdown. Server-side: the player indexes are far
// too big to ship to the browser.

/** One player: every name they go by (lower-cased by the caller or not —
 *  matching is case-insensitive) and the tournament ids they played in. */
export type NameIndex = ReadonlyArray<{ names: readonly string[]; tournamentIds: readonly string[] }>

/** Shortest term looked up: one or two letters would match half the index. */
export const MIN_TERM = 3

/** `term` appears in `name` starting at a word: "som" or "rakdee" in
 *  "somchai rakdee", but not "kba" in "akbar" — club codes like kba must not
 *  turn into a player filter through a surname that happens to contain them. */
function startsAWord(name: string, term: string): boolean {
  return name.startsWith(term) || name.includes(` ${term}`)
}

/**
 * `groups` is the search box's parsed query (parseSearchQuery): AND-groups of
 * OR-terms. Each group gives the tournaments of every player whose name
 * contains any of its terms; the groups are intersected. A group that matches
 * no player at all (a club, a round such as "qf", an event) is left out, so
 * "somchai & qf" filters by Somchai alone. Null — no filter — when no group
 * names a player.
 */
export function tournamentsForQuery(groups: readonly (readonly string[])[], index: NameIndex): Set<string> | null {
  let result: Set<string> | null = null
  for (const group of groups) {
    const terms = group.map((t) => t.trim().toLowerCase()).filter((t) => t.length >= MIN_TERM)
    if (terms.length === 0) continue
    const found = new Set<string>()
    let matchedPlayer = false
    for (const p of index) {
      if (!p.names.some((n) => { const ln = n.toLowerCase(); return terms.some((t) => startsAWord(ln, t)) })) continue
      matchedPlayer = true
      for (const id of p.tournamentIds) found.add(id.toUpperCase())
    }
    if (!matchedPlayer) continue
    if (result === null) { result = found; continue }
    const both = new Set<string>()
    result.forEach((id) => { if (found.has(id)) both.add(id) })
    result = both
  }
  return result
}

/**
 * tournamentsForQuery over finished tournaments (`index`) plus running and
 * upcoming ones, given as id → roster names. An open tournament whose roster
 * is null (not published or not readable yet) is kept whenever a filter
 * applies: nobody can tell whether the player is in it.
 */
export function filterWithRosters(
  groups: readonly (readonly string[])[],
  index: NameIndex,
  rosters: ReadonlyMap<string, readonly string[] | null>,
): Set<string> | null {
  const extra: Array<{ names: readonly string[]; tournamentIds: readonly string[] }> = []
  const unknown: string[] = []
  rosters.forEach((names, id) => {
    if (names === null) { unknown.push(id); return }
    for (const n of names) extra.push({ names: [n], tournamentIds: [id] })
  })
  const result = tournamentsForQuery(groups, [...index, ...extra])
  if (result) for (const id of unknown) result.add(id.toUpperCase())
  return result
}
