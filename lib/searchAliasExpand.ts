// How a search alias expands a typed term, shared by the site's search box
// (./searchAliases) and the batmatch-db MCP server, which loads this over SSH:
// no React and no path aliases here.

/** Aliases need a term of at least this many characters. */
export const MIN_ALIAS_PREFIX = 2

/** The aliases a term calls up: every one whose short name starts with it. */
export function aliasHits(term: string, aliases: Readonly<Record<string, string>>): Array<{ key: string; value: string }> {
  const t = term.trim().toLowerCase()
  if (t.length < MIN_ALIAS_PREFIX) return []
  return Object.entries(aliases)
    .filter(([key]) => key.startsWith(t))
    .map(([key, value]) => ({ key, value }))
}

/** The term itself, then the full names of its aliases, all lowercased. */
export function expandAliasTerm(term: string, aliases: Readonly<Record<string, string>>): string[] {
  const t = term.trim().toLowerCase()
  if (!t) return []
  return [t, ...aliasHits(t, aliases).map(a => a.value.toLowerCase())]
}
