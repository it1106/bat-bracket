import { readMeta } from '@/lib/tournament-meta'
import { loadExclusions } from '@/lib/tournament-exclusions'
import { getLevelOverrides } from '@/lib/tournament-level-overrides'
import type { BatEvent } from './bat-events'
import { eventLevel, readUpcomingEvents } from './refresh'

export type EventCategory = 'BWF' | 'BWF Jr.' | 'Others'

/** Groups what an event's page says in place of a BAT level. */
export function eventCategory(label: string): EventCategory {
  if (/junior/i.test(label)) return 'BWF Jr.'
  return /\bsuper\s*\d+|\binternational\s+(?:challenge|series)|\bfuture\s+series/i.test(label) ? 'BWF' : 'Others'
}

export type UpcomingEvent = BatEvent & {
  level: number | null
  /** Only when level is null and the event's page gives something in its place. */
  category: EventCategory | null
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
    out.push({ ...event, level, category: level === null && category ? eventCategory(category) : null })
  }
  return out
}
