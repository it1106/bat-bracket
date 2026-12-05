'use client'

import { useEffect, useState } from 'react'
import { parseSearchQuery, useSearchAliasesVersion } from './searchAliases'
import { MIN_TERM } from './playerTournamentFilter'

const DEBOUNCE_MS = 300

/** Upper-case ids of the tournaments to keep in the dropdown for the players
 *  named in the search box (via /api/players/tournaments): finished ones they
 *  played in, and running/upcoming ones (`openIds`) they're entered in or
 *  whose entrants aren't known yet. Null when the query names no player —
 *  then the dropdown is left unfiltered. Debounced; a failed lookup also
 *  means "no filter" rather than an empty list. */
export function usePlayerTournamentFilter(query: string, openIds: readonly string[]): Set<string> | null {
  const aliasesVersion = useSearchAliasesVersion()
  const [ids, setIds] = useState<Set<string> | null>(null)
  // A string, so a new array with the same ids doesn't refetch.
  const openKey = openIds.join(',')

  useEffect(() => {
    const groups = parseSearchQuery(query)
    if (!groups.some((g) => g.some((t) => t.trim().length >= MIN_TERM))) {
      setIds(null)
      return
    }
    const ctrl = new AbortController()
    const timer = setTimeout(() => {
      fetch(`/api/players/tournaments?g=${encodeURIComponent(JSON.stringify(groups))}&open=${encodeURIComponent(openKey)}`, { signal: ctrl.signal })
        .then((r) => (r.ok ? r.json() : { ids: null }))
        .then((body: { ids?: string[] | null }) => {
          setIds(Array.isArray(body.ids) ? new Set(body.ids.map((id) => id.toUpperCase())) : null)
        })
        .catch(() => { if (!ctrl.signal.aborted) setIds(null) })
    }, DEBOUNCE_MS)
    return () => { clearTimeout(timer); ctrl.abort() }
  }, [query, aliasesVersion, openKey])

  return ids
}
