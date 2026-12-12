import { readFullCache } from './day-cache'
import { readMeta } from './tournament-meta'
import { loadDiscovered } from './discovery-store'
import { mergeForApi } from './tournaments-merge'
import { parseTournamentsTxt } from './tournaments-txt'
import { readTournamentsTxt } from './tournaments-txt-files'
import { lookupByGuid } from './providers/bwf/sidecar'
import { readUpcomingEvents } from './upcoming/refresh'

// Tournaments for the /bmstats timeline: name, provider and first and last
// day, for those overlapping a window of days.

export interface TournamentSpan {
  name: string
  provider: string
  start: string
  /** Last day, when known. */
  end: string | null
}

/** The tournaments overlapping `from`..`to` (inclusive, YYYY-MM-DD), oldest
 *  first. An unknown end counts as a one-day tournament. */
export function tournamentSpans(list: TournamentSpan[], from: string, to: string): TournamentSpan[] {
  return list
    .filter((t) => t.start <= to && (t.end ?? t.start) >= from)
    .sort((a, b) => a.start.localeCompare(b.start) || a.name.localeCompare(b.name))
}

const REFRESH_MS = 10 * 60_000
const g = globalThis as typeof globalThis & { __timelineTournaments?: { key: string; at: number; spans: TournamentSpan[] } }

/** Tournaments in the window, read at most every ten minutes: reading every
 *  tournament's dates touches hundreds of cache files, and /bmstats polls
 *  every ten seconds. */
export async function getTimelineTournaments(from: string, to: string): Promise<TournamentSpan[]> {
  const key = `${from}..${to}`
  const held = g.__timelineTournaments
  if (held && held.key === key && Date.now() - held.at < REFRESH_MS) return held.spans
  const spans = await readTimelineTournaments(from, to)
  g.__timelineTournaments = { key, at: Date.now(), spans }
  return spans
}

/** Reads every known tournament's dates and keeps those in the window. Uses
 *  the same list as /api/tournaments, without its level and done lookups. */
async function readTimelineTournaments(from: string, to: string): Promise<TournamentSpan[]> {
  let parsed
  try {
    parsed = parseTournamentsTxt(readTournamentsTxt())
  } catch {
    parsed = { manualEntries: [], denySet: new Set<string>(), denyNamePatterns: [] }
  }
  const discovered = await loadDiscovered().catch(() => null)
  if (!discovered) return []
  const merged = mergeForApi(parsed.manualEntries, parsed.denySet, discovered, parsed.denyNamePatterns)
  const upcoming = new Map<string, string>()
  try {
    for (const e of readUpcomingEvents()) if (e.tournamentId) upcoming.set(e.tournamentId.toUpperCase(), e.endDate)
  } catch { /* no upcoming list yet */ }

  const all: TournamentSpan[] = []
  for (const e of merged) {
    const [meta, cached] = await Promise.all([readMeta(e.id), readFullCache(e.id)])
    const start = meta?.startDateIso ?? cached?.days[0]?.dateIso
    if (!start || start > to) continue
    const lastCached = cached?.days[cached.days.length - 1]?.dateIso
    const end = (e.provider === 'bwf' ? lookupByGuid(e.id)?.endDateIso?.slice(0, 10) : undefined)
      ?? upcoming.get(e.id.toUpperCase())
      ?? lastCached
      ?? null
    all.push({ name: e.name.replace(/\s+/g, ' ').trim(), provider: e.provider ?? 'bat', start, end: end && end >= start ? end : null })
  }
  return tournamentSpans(all, from, to)
}
