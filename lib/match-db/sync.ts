import Database from 'better-sqlite3'
import { createHash, randomBytes } from 'crypto'
import fs from 'fs'
import path from 'path'
import { isResolvedMatch } from '@/lib/playerIndex'
import { readMeta } from '@/lib/tournament-meta'
import { readIdentityMap } from '@/lib/player-index-cache'
import { readBatBirthYears } from '@/lib/bat-player-cache'
import { readKnownDobs } from '@/lib/bwf-player-dob-cache'
import { getLevelOverrides } from '@/lib/tournament-level-overrides'
import { loadExclusions } from '@/lib/tournament-exclusions'
import { readUpcomingEvents, eventLevel } from '@/lib/upcoming/refresh'
import { readClubChanges } from '@/lib/current-club/changes'
import { readClubCache } from '@/lib/current-club/cache'
import * as build from './build'
import { bangkokToday, type MatchDbInputs } from './build'
import { matchDbPath, MATCH_DB_SCHEMA_VERSION } from './schema'

export type SyncResult =
  | { status: 'built'; matches: number }
  | { status: 'unchanged' }
  | { status: 'failed'; error: string }

type Extras = Pick<MatchDbInputs, 'levels' | 'links' | 'batBirthYears' | 'bwfDobs' | 'upcoming' | 'profileClubs' | 'clubChanges'>

const STALE_TMP_MS = 3600_000

async function defaultExtras(byProvider: MatchDbInputs['byProvider']): Promise<Extras> {
  const levels: Record<string, number> = {}
  const batBirthYears: Record<string, Record<string, string>> = {}
  for (const t of byProvider.bat || []) {
    const level = (await readMeta(t.tournamentId).catch(() => null))?.level
    if (typeof level === 'number') levels[t.tournamentId.toUpperCase()] = level
    const years = await readBatBirthYears(t.tournamentId).catch(() => ({}))
    if (Object.keys(years).length) batBirthYears[t.tournamentId.toUpperCase()] = years
  }
  const bwfDobs = byProvider.bwf?.length ? await readKnownDobs().catch(() => ({})) : {}
  const map = await readIdentityMap().catch(() => null)
  const links = (map?.matches || []).filter(m => !m.rejected).map(m => ({ batSlug: m.batSlug, bwfSlug: m.bwfSlug }))
  const overrides = getLevelOverrides()
  const isExcluded = loadExclusions()
  const upcoming = []
  for (const e of readUpcomingEvents()) {
    if (isExcluded(e.tournamentId, e.name)) continue
    const id = e.tournamentId
    const batLevel = id ? (await readMeta(id).catch(() => null))?.level ?? overrides.get(id.toUpperCase()) ?? null : null
    const { pageLevel, ...event } = e
    upcoming.push({ ...event, level: eventLevel(batLevel, pageLevel) })
  }
  return { levels, links, batBirthYears, bwfDobs, upcoming, profileClubs: readClubCache(), clubChanges: readClubChanges() }
}

function sourceVersion(byProvider: MatchDbInputs['byProvider'], extras: Extras): string {
  const h = createHash('sha256').update(`schema:${MATCH_DB_SCHEMA_VERSION}|`)
  for (const provider of ['bat', 'bwf'] as const) {
    const inputs = [...(byProvider[provider] || [])].sort((a, b) => a.tournamentId.localeCompare(b.tournamentId))
    for (const i of inputs) {
      // Same signal the player index uses: JSON length catches added/changed
      // matches, the resolved count catches a winner flip of equal length.
      let resolved = 0
      for (const g of i.data.groups || []) for (const m of g.matches || []) if (isResolvedMatch(m)) resolved++
      h.update(`${provider}:${i.tournamentId}:${JSON.stringify(i.data).length}:${Object.keys(i.clubs).length}:${resolved}|`)
    }
  }
  h.update(JSON.stringify(extras.levels, Object.keys(extras.levels).sort()))
  // Birth data fills in over time as profiles are fetched: a new year or DOB
  // must rebuild the DB even when no match changed.
  const sorted = (o: Record<string, unknown> = {}) => Object.keys(o).sort().map(k => [k, o[k]])
  h.update(JSON.stringify(sorted(extras.bwfDobs)))
  h.update(JSON.stringify(sorted(extras.batBirthYears).map(([t, y]) => [t, sorted(y as Record<string, string>)])))
  // The upcoming list changes without any match changing, and only the
  // events still ahead matter, so hash them with today's date.
  h.update(JSON.stringify([bangkokToday(), extras.upcoming ?? []]))
  // A club fetched from a profile changes no match, so hash the clubs too.
  h.update(`changes:${(extras.clubChanges ?? []).length}|`)
  h.update(JSON.stringify(sorted(extras.profileClubs).map(([k, e]) => [k, (e as { club: string | null }).club])))
  h.update(JSON.stringify([...extras.links].sort((a, b) => (a.batSlug + a.bwfSlug).localeCompare(b.batSlug + b.bwfSlug))))
  return h.digest('hex')
}

function existingVersion(file: string): string | null {
  try {
    const db = new Database(file, { readonly: true, fileMustExist: true })
    try {
      return (db.prepare("SELECT value FROM meta WHERE key = 'source_version'").get() as { value: string } | undefined)?.value ?? null
    } finally { db.close() }
  } catch {
    return null
  }
}

function removeStaleTemps(file: string): void {
  const dir = path.dirname(file)
  const prefix = `${path.basename(file)}.`
  for (const name of fs.readdirSync(dir)) {
    if (!name.startsWith(prefix) || !name.endsWith('.tmp')) continue
    const p = path.join(dir, name)
    try { if (Date.now() - fs.statSync(p).mtimeMs > STALE_TMP_MS) fs.rmSync(p, { force: true }) } catch { /* raced */ }
  }
}

/** Rebuilds the match DB when its inputs changed. Never throws: a failure is
 *  logged and reported, and the previous DB file stays in place. */
export async function syncMatchDb(
  byProvider: MatchDbInputs['byProvider'],
  opts?: { file?: string; force?: boolean; loadExtras?: (byProvider: MatchDbInputs['byProvider']) => Promise<Extras> },
): Promise<SyncResult> {
  const file = opts?.file ?? matchDbPath()
  let tmp: string | null = null
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    removeStaleTemps(file)
    const extras = await (opts?.loadExtras ?? defaultExtras)(byProvider)
    const sv = sourceVersion(byProvider, extras)
    if (!opts?.force && existingVersion(file) === sv) return { status: 'unchanged' }
    tmp = `${file}.${process.pid}-${randomBytes(4).toString('hex')}.tmp`
    const { matches } = build.writeMatchDb(tmp, { byProvider, ...extras, sourceVersion: sv })
    fs.renameSync(tmp, file)
    tmp = null
    return { status: 'built', matches }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    console.log(`[match-db] build failed err=${msg}`)
    return { status: 'failed', error: msg }
  } finally {
    if (tmp) fs.rmSync(tmp, { force: true })
  }
}
