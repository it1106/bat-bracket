import { createHash } from 'crypto'
import { listAllTournaments } from '@/lib/tournaments-registry'
import { loadExclusions } from '@/lib/tournament-exclusions'
import { loadDiscovered } from '@/lib/discovery-store'
import { readFullCache, readDayCache } from '@/lib/day-cache'
import { readClubsCache, writeClubsCache } from '@/lib/clubs-cache'
import { playerClubCache, fetchTournamentPlayerClubs } from '@/lib/bracket-cache'
import {
  readIndexCache, writeIndexCache, writeLeaderboardsCache,
  readIdentityMap, writeIdentityMap, readPlayerLinks,
} from '@/lib/player-index-cache'
import { buildIndex, isResolvedMatch } from '@/lib/playerIndex'
import { getTodayIso } from '@/lib/today'
import { syncMatchDb } from '@/lib/match-db/sync'
import type { MatchDbInputs, MatchDbProvider } from '@/lib/match-db/build'
import { buildIdentityMap } from '@/lib/player-identity'
import { buildCombinedIndex, combinedSourceVersion } from '@/lib/player-index-merge'
import type { ProviderTag, PlayerIndex, PlayerIndexTournamentInput, MatchesData, MatchScheduleGroup } from '@/lib/types'

const PROVIDERS: ProviderTag[] = ['bat', 'bwf']
let inflight: Promise<{ rebuilt: ProviderTag[]; skipped: ProviderTag[] }> | null = null

// Fetches one day's match groups through the local /api/matches route, which
// pins a complete past day to .cache/days. Used to fill day caches that haven't
// been pinned by user traffic yet (e.g. a fresh server). `date` is the raw
// Buddhist-year token the matches route expects (MatchDay.date).
export type EnsureDay = (tournamentId: string, dateBuddhist: string) => Promise<MatchScheduleGroup[] | null>

export function makeOriginDayFetcher(origin: string): EnsureDay {
  return async (tournamentId, dateBuddhist) => {
    try {
      const res = await fetch(`${origin}/api/matches?tournament=${encodeURIComponent(tournamentId)}&date=${dateBuddhist}`)
      if (!res.ok) return null
      const data = await res.json() as { groups?: MatchScheduleGroup[] }
      return data.groups ?? null
    } catch {
      return null
    }
  }
}


/** Gathers every tournament of `provider` that belongs in the player index
 *  (pinned past tournaments plus started active ones), with all match days
 *  merged in and each match stamped with its calendar date. */
export async function collectProviderInputs(
  provider: ProviderTag,
  opts?: { ensureDay?: EnsureDay; activeData?: Map<string, MatchesData> },
): Promise<PlayerIndexTournamentInput[]> {
  // A tournament belongs in the index once it's entirely in the past,
  // which is exactly when .cache/full/<id>.json gets pinned. We don't
  // require the manual [done] marker — any tournament with a pinned full
  // cache is complete and stable enough to aggregate. Candidates come
  // from both the manual registry and the auto-discovered set (e.g.
  // กีฬาเยาวชนแห่งชาติ), which is BAT-only.
  const candidates = new Map<string, { id: string; name?: string }>()
  for (const e of listAllTournaments()) {
    if (e.provider === provider) candidates.set(e.id.toUpperCase(), { id: e.id, name: e.name })
  }
  if (provider === 'bat') {
    const disc = await loadDiscovered()
    for (const e of disc.entries) {
      const key = e.id.toUpperCase()
      if (!candidates.has(key)) candidates.set(key, { id: key, name: e.name })
    }
  }

  const inputs: PlayerIndexTournamentInput[] = []
  const todayIso = getTodayIso()
  const isExcluded = loadExclusions()
  for (const entry of Array.from(candidates.values())) {
    // Hidden tournaments (standalone senior events) stay out of player
    // profiles, leaderboards and the match DB too.
    if (isExcluded(entry.id, entry.name)) continue
    const pinned = await readFullCache(entry.id)
    const active = pinned ? undefined : opts?.activeData?.get(entry.id.toUpperCase())
    const full = pinned ?? active
    if (!full) continue
    const isActive = !pinned

    let clubs = await readClubsCache(entry.id)
    if (!clubs && provider === 'bat') {
      await fetchTournamentPlayerClubs(entry.id.toLowerCase()).catch(() => null)
      const prefix = `${entry.id.toLowerCase()}:`
      const fresh: Record<string, string> = {}
      playerClubCache.forEach((club, key) => {
        if (key.startsWith(prefix)) fresh[key.slice(prefix.length)] = club
      })
      if (Object.keys(fresh).length > 0) {
        await writeClubsCache(entry.id, fresh)
        clubs = fresh
      }
    }

    // Walk all per-day caches and union groups so the aggregator sees every match.
    // .cache/full/<id>.json only holds the currentDate's groups. Stamp each
    // match with its day's calendar date (BAT entries carry no usable date),
    // which the aggregator uses for recent-form ordering and the date label.
    const stamp = (groups: MatchScheduleGroup[], dateIso: string): MatchScheduleGroup[] => {
      for (const g of groups) for (const m of g.matches) m.dateIso = dateIso
      return groups
    }
    const allGroups: MatchScheduleGroup[] = []
    for (const d of full.days || []) {
      if (!d.dateIso) continue
      // Active tournament: future days carry no results — skip the fetch.
      if (isActive && d.dateIso > todayIso) continue
      // Active BAT tournament's live day: its in-memory `groups` hold only
      // the current day, so reuse them instead of re-fetching. (Other
      // providers, e.g. BWF, bundle *all* days into `groups`, so they must
      // fall through to the per-day fetch below to keep per-day attribution
      // and avoid double-counting.)
      if (isActive && provider === 'bat' && d.date === full.currentDate) {
        allGroups.push(...stamp(full.groups || [], d.dateIso))
        continue
      }
      const day = await readDayCache(entry.id, d.dateIso)
      if (day?.groups) { allGroups.push(...stamp(day.groups, d.dateIso)); continue }
      // Day not pinned yet (fresh server): fetch through the matches route,
      // which pins it for next time. No-op when no fetcher is supplied.
      if (opts?.ensureDay && d.date) {
        const groups = await opts.ensureDay(entry.id, d.date)
        if (groups) allGroups.push(...stamp(groups, d.dateIso))
      }
    }
    if (allGroups.length === 0 && full.groups?.length) {
      const currentDayIso = full.days?.find(d => d.date === full.currentDate)?.dateIso || ''
      allGroups.push(...stamp(full.groups, currentDayIso))
    }
    const mergedData: MatchesData = { ...full, groups: allGroups }

    // An active tournament that has started its schedule but played no
    // matches yet contributes nothing — don't let it churn the index.
    if (isActive && !mergedData.groups.some(g => g.matches.some(isResolvedMatch))) continue

    inputs.push({
      tournamentId: entry.id,
      tournamentName: entry.name || entry.id,
      tournamentDateIso: full.days?.[0]?.dateIso || '',
      data: mergedData,
      clubs: clubs || {},
    })
  }
  return inputs
}

export async function rebuildAll(opts?: { ensureDay?: EnsureDay; activeData?: Map<string, MatchesData> }): Promise<{ rebuilt: ProviderTag[]; skipped: ProviderTag[] }> {
  if (inflight) return inflight
  inflight = (async () => {
    const rebuilt: ProviderTag[] = []
    const skipped: ProviderTag[] = []
    const builtIndexes = new Map<ProviderTag, PlayerIndex>()
    const inputsByProvider: MatchDbInputs['byProvider'] = {}
    let collectFailed = false
    for (const provider of PROVIDERS) {
      try {
        let inputs: PlayerIndexTournamentInput[]
        try {
          inputs = await collectProviderInputs(provider, opts)
        } catch (err) {
          collectFailed = true
          throw err
        }
        inputsByProvider[provider as MatchDbProvider] = inputs

        // No past tournaments for this provider — don't clobber any prior index.
        if (inputs.length === 0) { skipped.push(provider); continue }

        const sv = computeSourceVersion(inputs)
        const existing = await readIndexCache(provider)
        if (existing && existing.sourceVersion === sv) { skipped.push(provider); continue }

        const { index, leaderboards } = buildIndex(provider, inputs)
        const now = new Date().toISOString()
        index.generatedAt = now
        leaderboards.generatedAt = now
        index.sourceVersion = sv
        leaderboards.sourceVersion = sv

        builtIndexes.set(provider, index)
        await writeIndexCache(index)
        await writeLeaderboardsCache(leaderboards)
        rebuilt.push(provider)
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'unknown'
        console.log(`[player-index-rebuild] failed provider=${provider} err=${msg}`)
        skipped.push(provider)
      }
    }

    // Combined step: runs if both bat and bwf indexes are available
    try {
      const batIdx = builtIndexes.get('bat') ?? await readIndexCache('bat')
      const bwfIdx = builtIndexes.get('bwf') ?? await readIndexCache('bwf')
      if (batIdx && bwfIdx) {
        const existingMap = await readIdentityMap()
        const playerLinks = await readPlayerLinks()
        const identityMap = buildIdentityMap(batIdx, bwfIdx, existingMap, playerLinks)
        identityMap.generatedAt = new Date().toISOString()
        await writeIdentityMap(identityMap)

        const sv = combinedSourceVersion(batIdx.sourceVersion, bwfIdx.sourceVersion)
        const existingCombined = await readIndexCache('combined')
        if (existingCombined && existingCombined.sourceVersion === sv) {
          skipped.push('combined')
        } else {
          const { index, leaderboards } = buildCombinedIndex(batIdx, bwfIdx, identityMap)
          const now = new Date().toISOString()
          index.generatedAt = now
          leaderboards.generatedAt = now
          index.sourceVersion = sv
          leaderboards.sourceVersion = sv
          await writeIndexCache(index)
          await writeLeaderboardsCache(leaderboards)
          rebuilt.push('combined')
        }
      } else {
        skipped.push('combined')
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'unknown'
      console.log(`[player-index-rebuild] failed provider=combined err=${msg}`)
      skipped.push('combined')
    }

    // Match DB for AI analysis (lib/match-db). Skipped when a provider's
    // inputs could not be collected or came back empty, so a transient failure
    // never replaces the DB with one missing a provider (the index keeps its
    // previous copy in the same case). syncMatchDb never throws.
    if (!collectFailed && PROVIDERS.every(p => (inputsByProvider[p as MatchDbProvider]?.length ?? 0) > 0)) {
      const db = await syncMatchDb(inputsByProvider)
      console.log(`[match-db] ${db.status}${db.status === 'built' ? ` matches=${db.matches}` : ''}`)
    }

    return { rebuilt, skipped }
  })()
  try { return await inflight } finally { inflight = null }
}

// Bump when the PlayerRecord/Leaderboard shape changes so a deploy forces a
// rebuild even though the underlying tournament data is unchanged. (sourceVersion
// otherwise only reflects input data, so a pure code change would be skipped.)
const SCHEMA_VERSION = 17

function computeSourceVersion(inputs: PlayerIndexTournamentInput[]): string {
  const sig = [...inputs]
    .sort((a, b) => a.tournamentId.localeCompare(b.tournamentId))
    .map(i => {
      // Count resolved matches so a winner-flip that preserves the JSON length
      // (e.g. a live result that didn't add characters) still bumps the version.
      let resolved = 0
      for (const g of i.data.groups || []) for (const m of g.matches || []) if (isResolvedMatch(m)) resolved++
      return `${i.tournamentId}:${JSON.stringify(i.data).length}:${Object.keys(i.clubs).length}:${resolved}`
    })
    .join('|')
  return createHash('sha256').update(`v${SCHEMA_VERSION}|${sig}`).digest('hex')
}
