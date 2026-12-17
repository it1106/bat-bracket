import { readMeta } from '@/lib/tournament-meta'
import { loadExclusions } from '@/lib/tournament-exclusions'
import { getLevelOverrides } from '@/lib/tournament-level-overrides'
import type { BatEvent } from './bat-events'
import { eventLevel, readUpcomingEvents } from './refresh'

export type UpcomingEvent = BatEvent & {
  level: number | null
  /** What the event's page gives in place of a BAT level ("Super 300"); only when level is null. */
  category: string | null
  /** Link to the prospectus PDF (ระเบียบการแข่งขัน), once published. */
  prospectus?: string | null
}

/** The cached calendar with each event's level, without the tournaments the
 *  site hides. Finished events are still in it. */
export async function listUpcomingEvents(): Promise<UpcomingEvent[]> {
  const overrides = getLevelOverrides()
  const isExcluded = loadExclusions()
  const out: UpcomingEvent[] = []
  for (const { pageLevel, category, ...event } of readUpcomingEvents()) {
    const id = event.tournamentId
    if (isExcluded(id, event.name)) continue
    const batLevel = id ? (await readMeta(id).catch(() => null))?.level ?? overrides.get(id.toUpperCase()) ?? null : null
    const level = eventLevel(batLevel, pageLevel)
    out.push({ ...event, level, category: level === null ? category : null })
  }
  return out
}
