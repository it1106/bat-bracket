'use client'

import { useEffect, useState } from 'react'
import type { Suggestion } from './searchSuggestions'

const DEBOUNCE_MS = 200
const MIN_CHARS = 2

interface Hit { name: string }

/** Player suggestions from /api/players/search hits: BAT names first, then
 *  BWF, each name once (case-insensitive). */
export function suggestionsFromHits(bat: Hit[] | null, bwf: Hit[] | null): Suggestion[] {
  const seen = new Set<string>()
  const out: Suggestion[] = []
  for (const h of [...(bat ?? []), ...(bwf ?? [])]) {
    const value = typeof h?.name === 'string' ? h.name.trim() : ''
    if (!value || seen.has(value.toLowerCase())) continue
    seen.add(value.toLowerCase())
    out.push({ value, kind: 'player' })
  }
  return out
}

async function search(provider: 'bat' | 'bwf', term: string, signal: AbortSignal): Promise<Hit[] | null> {
  const res = await fetch(`/api/players/search?provider=${provider}&q=${encodeURIComponent(term)}`, { signal })
  if (!res.ok) return null
  const body = (await res.json()) as { hits?: Hit[] }
  return Array.isArray(body.hits) ? body.hits : null
}

/** Name suggestions for the search box from the cross-tournament player
 *  index, for when no tournament is open and there are no matches to suggest
 *  from. `term` is the segment being typed (currentTerm); nothing is asked
 *  while `enabled` is false or the term is under two characters. */
export function usePlayerNameSuggestions(term: string, enabled: boolean): Suggestion[] {
  const [suggestions, setSuggestions] = useState<Suggestion[]>([])
  const q = term.trim()

  useEffect(() => {
    if (!enabled || q.length < MIN_CHARS) { setSuggestions([]); return }
    const ctrl = new AbortController()
    const timer = setTimeout(() => {
      Promise.all([
        search('bat', q, ctrl.signal).catch(() => null),
        search('bwf', q, ctrl.signal).catch(() => null),
      ]).then(([bat, bwf]) => {
        if (!ctrl.signal.aborted) setSuggestions(suggestionsFromHits(bat, bwf))
      })
    }, DEBOUNCE_MS)
    return () => { clearTimeout(timer); ctrl.abort() }
  }, [q, enabled])

  return suggestions
}
