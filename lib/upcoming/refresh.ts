import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import { matchDbPath } from '@/lib/match-db/schema'
import { resolveBatLevel } from '@/lib/providers/bat-level-runtime'
import { readMeta } from '@/lib/tournament-meta'
import { parseBatEvents, type BatEvent } from './bat-events'

/** Keeps a cached copy of badmintonthai.or.th's upcoming events, fetched at
 *  most every 3 hours. A failed fetch or an empty parse never replaces the last good
 *  copy. */

export const UPCOMING_URL = 'https://badmintonthai.or.th/events/'
export const UPCOMING_REFRESH_MS = 3 * 3_600_000

const cacheSchema = z.object({
  fetchedAt: z.string(),
  events: z.array(z.object({
    name: z.string(), startDate: z.string(), endDate: z.string(), venue: z.string(),
    url: z.string(), tournamentId: z.string().nullable(),
  })),
  /** Tournament ID -> level found so far, so a newly resolved level counts as a change. */
  levels: z.record(z.string(), z.number().nullable()).optional(),
})

export function upcomingCacheFile(): string {
  return path.join(path.dirname(matchDbPath()), 'upcoming-bat-events.json')
}

function readCache(file: string): z.infer<typeof cacheSchema> | null {
  try { return cacheSchema.parse(JSON.parse(fs.readFileSync(file, 'utf8'))) } catch { return null }
}

export function readUpcomingEvents(file = upcomingCacheFile()): BatEvent[] {
  return readCache(file)?.events ?? []
}

async function fetchEventsPage(): Promise<string> {
  const res = await fetch(UPCOMING_URL, {
    redirect: 'follow', signal: AbortSignal.timeout(15_000),
    headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36' },
  })
  if (!res.ok) throw new Error(`status ${res.status}`)
  return res.text()
}

export async function refreshUpcomingBatEvents(deps: {
  fetchHtml?: () => Promise<string>
  now?: Date
  file?: string
  resolveLevel?: (id: string) => Promise<void>
  readLevel?: (id: string) => Promise<number | null>
} = {}): Promise<{ changed: boolean }> {
  const file = deps.file ?? upcomingCacheFile()
  const now = deps.now ?? new Date()
  const previous = readCache(file)
  if (previous && now.getTime() - Date.parse(previous.fetchedAt) < UPCOMING_REFRESH_MS) return { changed: false }
  let events: BatEvent[]
  try {
    events = parseBatEvents(await (deps.fetchHtml ?? fetchEventsPage)())
  } catch (err) {
    console.warn('[upcoming] fetch failed', err instanceof Error ? err.message : err)
    return { changed: false }
  }
  if (events.length === 0) {
    console.warn('[upcoming] no events parsed; keeping the cached list')
    return { changed: false }
  }
  // Look up levels first (cheap: checked tournaments are skipped), so the
  // rebuild this refresh triggers already has them.
  const ids = Array.from(new Set(events.map(e => e.tournamentId).filter((id): id is string => !!id)))
  const resolve = deps.resolveLevel ?? resolveBatLevel
  for (const id of ids) await resolve(id).catch(() => {}) // one at a time, to go easy on BAT
  const read = deps.readLevel ?? (async (id: string) => (await readMeta(id).catch(() => null))?.level ?? null)
  const levels: Record<string, number | null> = {}
  for (const id of ids) levels[id] = await read(id).catch(() => null)
  const changed = JSON.stringify(events) !== JSON.stringify(previous?.events ?? null) ||
    JSON.stringify(levels) !== JSON.stringify(previous?.levels ?? {})
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
    fs.writeFileSync(tmp, JSON.stringify({ fetchedAt: now.toISOString(), events, levels }))
    fs.renameSync(tmp, file)
  } catch (err) {
    console.warn('[upcoming] cache write failed', err instanceof Error ? err.message : err)
    return { changed: false }
  }
  return { changed }
}
