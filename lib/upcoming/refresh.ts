import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import { bangkokToday } from '@/lib/match-db/build'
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
    deadline: z.string().nullable().default(null),
    closed: z.boolean().default(false),
  })),
  /** Tournament ID -> level found so far, so a newly resolved level counts as a change. */
  levels: z.record(z.string(), z.number().nullable()).optional(),
  /** Event page URL -> the level its badmintonthai.or.th page states, for events BAT gives none. */
  pageLevels: z.record(z.string(), z.object({ level: z.number().nullable(), checkedAt: z.string() })).optional(),
})

/** Event pages read per refresh, one at a time, PAGE_GAP_MS apart. */
export const MAX_EVENT_PAGES_PER_REFRESH = 20
const PAGE_GAP_MS = 1000
/** A page without a level is read again after a week; one with a level after a month. */
const RECHECK_NO_LEVEL_MS = 7 * 86_400_000
const RECHECK_LEVEL_MS = 30 * 86_400_000

/** "ระดับการแข่งขัน … Level 2" on an event's own page; null when it states none. */
export function parseEventPageLevel(html: string): number | null {
  const text = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
  const m = /ระดับการแข่งขัน\s*:?\s*Level\s*(\d)/i.exec(text)
  return m ? Number(m[1]) : null
}

export function upcomingCacheFile(): string {
  return path.join(path.dirname(matchDbPath()), 'upcoming-bat-events.json')
}

function readCache(file: string): z.infer<typeof cacheSchema> | null {
  try { return cacheSchema.parse(JSON.parse(fs.readFileSync(file, 'utf8'))) } catch { return null }
}

/** The cached events, each with the level its own page states (null if none or not read yet). */
export function readUpcomingEvents(file = upcomingCacheFile()): Array<BatEvent & { pageLevel: number | null }> {
  const c = readCache(file)
  return (c?.events ?? []).map(e => ({ ...e, pageLevel: c?.pageLevels?.[e.url]?.level ?? null }))
}

async function fetchEventPageHtml(url: string): Promise<string> {
  const res = await fetch(url, {
    redirect: 'follow', signal: AbortSignal.timeout(15_000),
    headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36' },
  })
  if (!res.ok) throw new Error(`status ${res.status}`)
  return res.text()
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
  fetchEventPage?: (url: string) => Promise<string>
  pageGapMs?: number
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
  events = withKnownDeadlines(events, previous?.events ?? [], now)
  // Look up levels first (cheap: checked tournaments are skipped), so the
  // rebuild this refresh triggers already has them.
  const ids = Array.from(new Set(events.map(e => e.tournamentId).filter((id): id is string => !!id)))
  const resolve = deps.resolveLevel ?? resolveBatLevel
  for (const id of ids) await resolve(id).catch(() => {}) // one at a time, to go easy on BAT
  const read = deps.readLevel ?? (async (id: string) => (await readMeta(id).catch(() => null))?.level ?? null)
  const levels: Record<string, number | null> = {}
  for (const id of ids) levels[id] = await read(id).catch(() => null)
  const pageLevels = await refreshPageLevels(events, levels, previous?.pageLevels ?? {}, now, deps)
  const levelsOf = (p: Record<string, { level: number | null }>) => JSON.stringify(Object.entries(p).map(([u, v]) => [u, v.level]).sort())
  const changed = JSON.stringify(events) !== JSON.stringify(previous?.events ?? null) ||
    JSON.stringify(levels) !== JSON.stringify(previous?.levels ?? {}) ||
    levelsOf(pageLevels) !== levelsOf(previous?.pageLevels ?? {})
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
    fs.writeFileSync(tmp, JSON.stringify({ fetchedAt: now.toISOString(), events, levels, pageLevels }))
    fs.renameSync(tmp, file)
  } catch (err) {
    console.warn('[upcoming] cache write failed', err instanceof Error ? err.message : err)
    return { changed: false }
  }
  return { changed }
}

/** The calendar drops an event's deadline once entries close, so a known one
 *  that has passed is kept, as is one whose notice no longer shows a readable
 *  date. A deadline removed before its day was withdrawn, and is dropped. */
function withKnownDeadlines(events: BatEvent[], previous: BatEvent[], now: Date): BatEvent[] {
  const known = new Map(previous.map(e => [e.url, e.deadline ?? null]))
  const today = bangkokToday(now)
  return events.map(e => {
    if (e.deadline) return e
    const last = known.get(e.url) ?? null
    const keep = last !== null && (e.deadline === undefined || last < today)
    return { ...e, deadline: keep ? last : null }
  })
}

/** An upcoming event's level: BAT's tournament page wins, its own page fills the gap. */
export function eventLevel(batLevel: number | null, pageLevel: number | null): number | null {
  return batLevel ?? pageLevel
}

type PageLevels = Record<string, { level: number | null; checkedAt: string }>

/** Reads the level from the badmintonthai.or.th page of events that have not
 *  finished and get no level from BAT: never-read pages first, then the
 *  oldest due, at most MAX_EVENT_PAGES_PER_REFRESH, one at a time. The first
 *  failed fetch ends the round (the site is struggling); nothing is recorded
 *  for it. */
async function refreshPageLevels(events: BatEvent[], batLevels: Record<string, number | null>, previous: PageLevels,
  now: Date, deps: { fetchEventPage?: (url: string) => Promise<string>; pageGapMs?: number }): Promise<PageLevels> {
  const today = now.toISOString().slice(0, 10)
  const urls = new Set(events.map(e => e.url))
  const out: PageLevels = Object.fromEntries(Object.entries(previous).filter(([u]) => urls.has(u)))
  const due = (u: string) => {
    const p = out[u]
    if (!p) return true
    return now.getTime() - Date.parse(p.checkedAt) >= (p.level === null ? RECHECK_NO_LEVEL_MS : RECHECK_LEVEL_MS)
  }
  const when = (u: string) => (out[u] ? Date.parse(out[u].checkedAt) : -Infinity)
  const todo = Array.from(new Set(events
    .filter(e => e.endDate >= today && (!e.tournamentId || batLevels[e.tournamentId] == null) && due(e.url))
    .map(e => e.url))).sort((a, b) => when(a) - when(b)).slice(0, MAX_EVENT_PAGES_PER_REFRESH)
  const fetchPage = deps.fetchEventPage ?? fetchEventPageHtml
  const gap = deps.pageGapMs ?? PAGE_GAP_MS
  for (let i = 0; i < todo.length; i++) {
    if (i > 0 && gap > 0) await new Promise(r => setTimeout(r, gap))
    let html: string
    try { html = await fetchPage(todo[i]) } catch (err) {
      console.warn('[upcoming] event page fetch failed', err instanceof Error ? err.message : err)
      break
    }
    out[todo[i]] = { level: parseEventPageLevel(html), checkedAt: now.toISOString() }
  }
  return out
}
