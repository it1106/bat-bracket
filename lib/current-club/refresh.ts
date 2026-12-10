import Database from 'better-sqlite3'
import { matchDbPath } from '@/lib/match-db/schema'
import { type ClubEntry, currentClubFile, readClubCache, writeClubEntry } from './cache'
import { fetchProfileClub } from './fetch'

/** A question serves a cached club up to a week old. */
export const ASK_MAX_AGE_MS = 7 * 86_400_000
/** The background sweep re-checks a club after about a month. */
export const SWEEP_MAX_AGE_MS = 30 * 86_400_000

export type RefreshResult =
  | { status: 'cached' | 'fetched'; entry: ClubEntry }
  | { status: 'not_found' }
  | { status: 'failed'; error: string; entry?: ClubEntry }

/** The newest BAT tournament the player has a recorded player id in. */
export function latestBatAppearance(db: Database.Database, key: string): { tournamentId: string; playerId: string } | null {
  const row = db.prepare(`
    SELECT m.tournament_id AS tournamentId, mp.player_id AS playerId
    FROM match_players mp JOIN matches m ON m.id = mp.match_id
    WHERE mp.provider = 'bat' AND mp.player_key = ? AND mp.player_id IS NOT NULL
    ORDER BY m.date DESC, m.id DESC LIMIT 1`).get(key) as { tournamentId: string; playerId: string } | undefined
  return row ?? null
}

function openDb(): Database.Database {
  return new Database(matchDbPath(), { readonly: true, fileMustExist: true })
}

const inFlight = new Map<string, Promise<RefreshResult>>()

/** The player's profile club: the cached one when younger than maxAgeMs,
 *  else fetched from BAT (one request with a known profile URL). Concurrent
 *  calls for one player share the fetch; a failure keeps the old entry. */
export function refreshCurrentClub(key: string, opts: {
  maxAgeMs?: number
  now?: Date
  file?: string
  db?: Database.Database
  fetch?: typeof fetchProfileClub
} = {}): Promise<RefreshResult> {
  const file = opts.file ?? currentClubFile()
  const now = opts.now ?? new Date()
  const cached = readClubCache(file)[key]
  if (cached && now.getTime() - Date.parse(cached.fetchedAt) < (opts.maxAgeMs ?? ASK_MAX_AGE_MS)) {
    return Promise.resolve({ status: 'cached', entry: cached })
  }
  const flightKey = `${file}|${key}`
  const pending = inFlight.get(flightKey)
  if (pending) return pending
  const run = doRefresh(key, cached, file, now, opts).finally(() => inFlight.delete(flightKey))
  inFlight.set(flightKey, run)
  return run
}

async function doRefresh(key: string, cached: ClubEntry | undefined, file: string, now: Date,
  opts: { db?: Database.Database; fetch?: typeof fetchProfileClub }): Promise<RefreshResult> {
  const fetch = opts.fetch ?? fetchProfileClub
  const fail = (err: unknown): RefreshResult =>
    ({ status: 'failed', error: err instanceof Error ? err.message : String(err), ...(cached && { entry: cached }) })
  let result: { club: string | null; profileUrl: string } | null = null
  if (cached?.profileUrl) {
    try { result = await fetch({ profileUrl: cached.profileUrl }) } catch { /* rediscover below */ }
  }
  if (!result) {
    let db: Database.Database | undefined
    let where: { tournamentId: string; playerId: string } | null
    try {
      db = opts.db ?? openDb()
      where = latestBatAppearance(db, key)
    } catch (err) {
      return fail(err)
    } finally {
      if (db && !opts.db) db.close()
    }
    if (!where) return cached ? fail(new Error('no BAT appearance')) : { status: 'not_found' }
    try { result = await fetch(where) } catch (err) { return fail(err) }
  }
  const entry: ClubEntry = { club: result.club, profileUrl: result.profileUrl, fetchedAt: now.toISOString() }
  try { writeClubEntry(key, entry, file) } catch (err) { return fail(err) }
  return { status: 'fetched', entry }
}

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms))

/** One slice of the monthly sweep: BAT players with a match in the last 12
 *  months whose club was never checked or is over 30 days old, never-checked
 *  first, then oldest. One at a time; three failures in a row end the slice. */
export async function sweepCurrentClubs(opts: {
  now?: Date
  limit?: number
  gapMs?: number
  file?: string
  db?: Database.Database
  refresh?: typeof refreshCurrentClub
} = {}): Promise<{ refreshed: number; failed: number; changed: boolean }> {
  const now = opts.now ?? new Date()
  const file = opts.file ?? currentClubFile()
  const limit = opts.limit ?? 6
  const gapMs = opts.gapMs ?? 1000
  const refresh = opts.refresh ?? refreshCurrentClub
  const since = new Date(now.getTime() - 365 * 86_400_000).toISOString().slice(0, 10)

  let keys: string[]
  const db = opts.db ?? openDb()
  try {
    keys = (db.prepare(`
      SELECT DISTINCT mp.player_key AS k FROM match_players mp JOIN matches m ON m.id = mp.match_id
      WHERE mp.provider = 'bat' AND m.date >= ?`).all(since) as Array<{ k: string }>).map(r => r.k)
  } finally {
    if (!opts.db) db.close()
  }

  const cache = readClubCache(file)
  const age = (k: string) => (cache[k] ? now.getTime() - Date.parse(cache[k].fetchedAt) : Infinity)
  const due = keys.filter(k => age(k) >= SWEEP_MAX_AGE_MS).sort((a, b) => age(b) - age(a)).slice(0, limit)

  let refreshed = 0, failed = 0, failStreak = 0, changed = false
  for (let i = 0; i < due.length; i++) {
    const key = due[i]
    if (i > 0 && gapMs > 0) await sleep(gapMs)
    const r = await refresh(key, { now, file, db: opts.db, maxAgeMs: SWEEP_MAX_AGE_MS })
    if (r.status === 'fetched' || r.status === 'cached') {
      refreshed++
      failStreak = 0
      if (r.entry.club !== (cache[key]?.club ?? null)) changed = true
    } else if (r.status === 'failed') {
      failed++
      if (++failStreak >= 3) break
    }
  }
  return { refreshed, failed, changed }
}
