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
