import { readClubsCache } from '@/lib/clubs-cache'
import { loadDiscovered } from '@/lib/discovery-store'
import { getMatchesFull } from '@/lib/matches-full-memcache'
import { getTodayIso } from '@/lib/today'
import { listAllTournaments, resolveRef } from '@/lib/tournaments-registry'
import { buildLiveSchedule, liveSchedulePath, writeLiveSchedule, type LiveTournament } from './live'
import { matchDbPath } from './schema'

/** Writes the live schedule (lib/match-db/live) for the tournaments the
 *  schedule warmer just refreshed, from the schedules already in memory: it
 *  asks BAT and BWF for nothing. Written every pass, even empty, so a finished
 *  tournament drops out. Never throws. */
export async function refreshLiveSchedule(warmedIds: string[], file = liveSchedulePath(matchDbPath())): Promise<number | null> {
  try {
    const names = new Map<string, string>()
    for (const e of listAllTournaments()) if (e.name) names.set(e.id.toUpperCase(), e.name)
    const discovered = await loadDiscovered().catch(() => ({ entries: [] as Array<{ id: string; name: string }> }))
    for (const e of discovered.entries) if (!names.has(e.id.toUpperCase())) names.set(e.id.toUpperCase(), e.name)

    const tournaments: LiveTournament[] = []
    for (const id of warmedIds) {
      const data = getMatchesFull(id)?.data
      if (!data) continue
      const provider = resolveRef(id)?.provider === 'bwf' ? 'bwf' : 'bat'
      const clubs = provider === 'bat' ? (await readClubsCache(id).catch(() => null)) ?? undefined : undefined
      tournaments.push({ id, provider, name: names.get(id.toUpperCase()) || id, data, clubs })
    }
    const schedule = buildLiveSchedule(tournaments, getTodayIso())
    writeLiveSchedule(file, schedule)
    return schedule.matches.length
  } catch (err) {
    console.log(`[live-schedule] write failed err=${err instanceof Error ? err.message : String(err)}`)
    return null
  }
}
