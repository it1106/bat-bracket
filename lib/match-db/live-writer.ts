import { cache as bracketCache, makeBracketKey, rawHtmlCache, refreshBracketForResult } from '@/lib/bracket-cache'
import { readClubsCache } from '@/lib/clubs-cache'
import { getCached as getCachedDraws, readDrawsDisk } from '@/lib/draws-cache'
import { loadDiscovered } from '@/lib/discovery-store'
import { getMatchesFull } from '@/lib/matches-full-memcache'
import { isResolvedMatch } from '@/lib/playerIndex'
import { parseBracketRounds } from '@/lib/scraper'
import { getTodayIso } from '@/lib/today'
import { loadExclusions } from '@/lib/tournament-exclusions'
import { listAllTournaments, resolveRef } from '@/lib/tournaments-registry'
import type { BracketRound, MatchesData } from '@/lib/types'
import { parseBkRounds } from './bk-rounds'
import { buildLiveSchedule, liveSchedulePath, writeLiveSchedule, type LiveTournament } from './live'
import { matchDbPath } from './schema'

// Parsed rounds per bracket key, reused until the cached HTML changes: a
// bracket is ~100 KB of markup and a live tournament has dozens of draws.
const parsedRounds = new Map<string, { html: string; rounds: BracketRound[] }>()

/** A draw's bracket as rounds, from the bracket cache only (never fetched
 *  here). BAT's raw page when held, else the app's rendered bracket (BWF, and
 *  BAT's legacy draws). */
export function bracketRoundsFor(guid: string, drawNum: string): BracketRound[] {
  const key = makeBracketKey(guid, drawNum)
  const raw = rawHtmlCache.get(key)
  const rendered = bracketCache.get(key)?.bracket.html
  const html = raw || rendered || ''
  if (!html) return []
  const hit = parsedRounds.get(key)
  if (hit && hit.html === html) return hit.rounds
  let rounds = raw ? parseBracketRounds(raw) : []
  if (!rounds.length && rendered) rounds = parseBkRounds(rendered)
  parsedRounds.set(key, { html, rounds })
  return rounds
}

/** A tournament's draws, number -> name: the draws cache, else the copy on
 *  disk, plus any draw its schedule names. A tournament found by discovery is
 *  not in the draws cache until someone opens it, but its brackets and
 *  schedule are already in memory. */
async function drawsOf(id: string, data: MatchesData): Promise<Map<string, string>> {
  const draws = new Map<string, string>()
  const listed = getCachedDraws(id)?.draws ?? (await readDrawsDisk(id).catch(() => null))?.draws ?? []
  for (const d of listed) if (d.drawNum) draws.set(d.drawNum, d.name || d.drawNum)
  for (const g of data.groups || []) {
    for (const m of g.matches || []) {
      if (m.drawNum && !draws.has(m.drawNum)) draws.set(m.drawNum, m.eventName || m.draw || m.drawNum)
    }
  }
  return draws
}

const idsKey = (ids: string[]) => ids.filter(Boolean).slice().sort().join(',')

/** Asks for a fresh copy of each bracket that still shows as unplayed a match
 *  the schedule has a result for, so the next round's pairing follows the
 *  score. refreshBracketForResult asks once per match, which bounds the cost
 *  at one fetch per finished match. */
function refreshLaggingBrackets(guid: string, data: MatchesData, brackets: NonNullable<LiveTournament['brackets']>): void {
  const byDraw = new Map(brackets.map(b => [b.drawNum, b.rounds]))
  for (const g of data.groups || []) {
    for (const m of g.matches || []) {
      if (!m.drawNum || !isResolvedMatch(m)) continue
      const rounds = byDraw.get(m.drawNum)
      if (!rounds) continue
      const key = idsKey([...(m.team1 || []), ...(m.team2 || [])].map(p => p.playerId))
      if (!key) continue
      const lagging = rounds.some(r => r.matches.some(s => !s.winner && idsKey([...s.teams[0], ...s.teams[1]].map(p => p.playerId)) === key))
      if (lagging) refreshBracketForResult(guid, m.drawNum, key)
    }
  }
}

/** Writes the live schedule (lib/match-db/live) for the tournaments the
 *  schedule warmer just refreshed, from the schedules and brackets already in
 *  memory. The only upstream request it can cause is a bracket refresh for a
 *  result the bracket lacks (refreshLaggingBrackets), picked up next pass. Written every pass, even empty, so a finished
 *  tournament drops out. Never throws. */
export async function refreshLiveSchedule(warmedIds: string[], file = liveSchedulePath(matchDbPath())): Promise<number | null> {
  try {
    const names = new Map<string, string>()
    for (const e of listAllTournaments()) if (e.name) names.set(e.id.toUpperCase(), e.name)
    const discovered = await loadDiscovered().catch(() => ({ entries: [] as Array<{ id: string; name: string }> }))
    for (const e of discovered.entries) if (!names.has(e.id.toUpperCase())) names.set(e.id.toUpperCase(), e.name)

    const tournaments: LiveTournament[] = []
    const isExcluded = loadExclusions()
    for (const id of warmedIds) {
      if (isExcluded(id, names.get(id.toUpperCase()))) continue
      const data = getMatchesFull(id)?.data
      if (!data) continue
      const provider = resolveRef(id)?.provider === 'bwf' ? 'bwf' : 'bat'
      const clubs = provider === 'bat' ? (await readClubsCache(id).catch(() => null)) ?? undefined : undefined
      const brackets = Array.from(await drawsOf(id, data))
        .map(([drawNum, drawName]) => ({ drawNum, drawName, rounds: bracketRoundsFor(id, drawNum) }))
        .filter(b => b.rounds.length)
      refreshLaggingBrackets(id, data, brackets)
      tournaments.push({ id, provider, name: names.get(id.toUpperCase()) || id, data, clubs, brackets })
    }
    const schedule = buildLiveSchedule(tournaments, getTodayIso())
    writeLiveSchedule(file, schedule)
    return schedule.matches.length
  } catch (err) {
    console.log(`[live-schedule] write failed err=${err instanceof Error ? err.message : String(err)}`)
    return null
  }
}
