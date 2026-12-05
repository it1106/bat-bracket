import { promises as fs } from 'fs'
import path from 'path'
import { fetchTournamentPlayerClubs, hasPlayerRoster, playerNameCache } from '@/lib/bracket-cache'
import { readFullCache } from '@/lib/day-cache'
import type { MatchScheduleGroup } from '@/lib/types'

// Who is in a running or upcoming tournament, for the search box's tournament
// filter. The player index only covers matches already played, so an event
// that hasn't started (or has barely started) needs its entrants from
// elsewhere:
//  - BAT: the tournament's /Players roster, read once per process
//    (fetchTournamentPlayerClubs) into playerNameCache, which the bracket walk
//    also fills.
//  - any provider: names in the cached match schedule (.cache/full and
//    .cache/days), which is how BWF events are covered once their schedule
//    is out.

/** "อรุณจิตต์, เกรียงไกร" → "เกรียงไกร อรุณจิตต์"; null for a name without
 *  exactly one comma. */
export function flipLastFirst(name: string): string | null {
  const parts = name.split(',')
  if (parts.length !== 2) return null
  const [last, first] = parts.map((p) => p.trim())
  return last && first ? `${first} ${last}` : null
}

function namesFromGroups(groups: MatchScheduleGroup[] | undefined, into: Set<string>): void {
  for (const g of groups ?? []) {
    for (const m of g.matches) {
      for (const p of [...m.team1, ...m.team2]) if (p.name) into.add(p.name)
    }
  }
}

async function namesFromSchedule(id: string, into: Set<string>): Promise<void> {
  const lower = id.toLowerCase()
  const full = await readFullCache(lower)
  namesFromGroups(full?.groups, into)
  const dir = path.join(process.cwd(), '.cache', 'days', lower)
  let files: string[] = []
  try { files = (await fs.readdir(dir)).filter((f) => f.endsWith('.json')) } catch { return }
  for (const f of files) {
    try {
      const day = JSON.parse(await fs.readFile(path.join(dir, f), 'utf8')) as { groups?: MatchScheduleGroup[] }
      namesFromGroups(day.groups, into)
    } catch { /* a half-written or odd file: skip it */ }
  }
}

/** Entrant names for one running or upcoming tournament, or null when none
 *  are known yet. `mayAskBat` says whether this request may spend a BAT call
 *  on the roster (lib/rate-limit); a roster already read costs nothing. */
export async function openTournamentRoster(
  id: string,
  provider: 'bat' | 'bwf',
  mayAskBat: () => boolean,
): Promise<string[] | null> {
  const names = new Set<string>()
  if (provider === 'bat') {
    const lower = id.toLowerCase()
    if (hasPlayerRoster(lower) || mayAskBat()) await fetchTournamentPlayerClubs(lower)
    const prefix = `${lower}:`
    playerNameCache.forEach((name, key) => {
      if (!key.startsWith(prefix) || !name) return
      names.add(name)
      // The /Players roster writes "Last, First"; the draws, the index and
      // what people type use "First Last".
      const flipped = flipLastFirst(name)
      if (flipped) names.add(flipped)
    })
  }
  await namesFromSchedule(id, names)
  return names.size > 0 ? Array.from(names) : null
}
