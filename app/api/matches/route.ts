import { NextResponse } from 'next/server'
import { isTournamentId, isScheduleDate, badParam } from '@/lib/api-params'
import { isInternalRequest } from '@/lib/internal-token'
import { publicFreshGate, allowUpstream, upstreamGate, tooManyRequests } from '@/lib/rate-limit'
import { parseMatchesFull, parseMatchesPartial, parseBracketContext } from '@/lib/scraper'
import { cache as bracketCache, bracketHtmlForSchedule, siblingLookupCache, feederLookupCache, nextLookupCache, resultLookupCache, resultsBracketLacks, refreshBracketForResult, makeBracketKey, ensureBracketsLoaded } from '@/lib/bracket-cache'
import { batFetch } from '@/lib/bat-fetch'
import { isLegacyOnlyResponse } from '@/lib/legacy-scraper'
import { fetchLegacyMatches, markLegacyOnly, isKnownLegacyOnly } from '@/lib/legacy-bat-fetch'
import { readDayCache, writeDayCache, isDayComplete, shouldMemcacheDayResult, readFullCache, writeFullCache, isAllPast, fetchDayMatchGroups } from '@/lib/day-cache'
import { resolveRef } from '@/lib/tournaments-registry'
import { staleHeaders } from '@/lib/stale-headers'
import { readLastGoodDay, writeLastGoodDay, readLastGoodFull, writeLastGoodFull } from '@/lib/schedule-last-good'
import { providerFor } from '@/lib/providers/resolve'
import { getTodayIso } from '@/lib/today'
import { stampResultTimes } from '@/lib/result-times'
import { persistMetaIfChanged } from '@/lib/tournament-meta'
import { MATCHES_FULL_TTL_MS, getMatchesFull, setMatchesFull, shouldPersistFullResult } from '@/lib/matches-full-memcache'
import { inBackoff, markUpstreamFailure as markBatFailure, clearUpstreamFailure as clearBatFailure } from '@/lib/upstream-backoff'
import type { MatchScheduleGroup, MatchEntry, MatchesData, MatchPlayer } from '@/lib/types'

export const maxDuration = 30

// Full-schedule cache: feeds the day-list and group skeletons. Live updates
// flow through the per-day path below, so this can be cached longer. The Map
// itself lives in lib/matches-full-memcache so the background warmer
// (instrumentation) and this route share one instance.

// Per-day cache TTL mirrors the Cache-Control logic below: past days are
// immutable in practice, future days only update with schedule changes, and
// today's matches need near-real-time freshness for the live scoreboard.
const matchesDayCache = new Map<string, { data: Pick<MatchesData, 'groups'>; ts: number }>()

// Today's cache lifetime adapts to whether play is in progress. nowPlaying is
// BAT's in-court indicator (icon-sport2), carried through parseMatchGroups →
// parseSingleMatch onto every schedule match. While any match is live, results
// and the schedule shift minute-to-minute, so cache tightly (60 s). When the
// day is calm — nothing on court — the schedule barely moves, so cache long
// enough that the per-worker warmer can keep it hot for a fast first reach.
// This must exceed the warmer's ~4-min cadence (else a cold gap reopens) and
// also bounds how long live-mode activation can lag once a session starts.
const TODAY_CALM_TTL_MS = 5 * 60_000

// A `fresh=1` read of one day that is under way, by its memKey. Everyone else
// who asks for that day fresh meanwhile waits for this one read instead of
// starting their own; it resolves to null if the read fails.
type DayData = Pick<MatchesData, 'groups' | 'scheduleUnpublished'>
const freshInFlight = new Map<string, Promise<DayData | null>>()
function hasLiveMatches(data: Pick<MatchesData, 'groups'>): boolean {
  return data.groups.some((g) => g.matches.some((m) => m.nowPlaying))
}
function dayCacheTtlMs(dateIso: string, todayIso: string, data?: Pick<MatchesData, 'groups'>): number {
  if (dateIso < todayIso) return 60 * 60_000                       // past: 60 min
  if (dateIso > todayIso) return 10 * 60_000                       // future: 10 min
  return data && hasLiveMatches(data) ? 60_000 : TODAY_CALM_TTL_MS // today: live vs calm
}

// Circuit breaker for upstream outages — the shared one in
// lib/upstream-backoff, keyed per memKey (tournament+date for day,
// tournament for full) so a single bad date doesn't pause requests for other
// dates. The player panel resolves the same full schedule and shares the
// breaker on the tournament key, so an outage either of them hits is an
// outage for both.
// When mem-cache has a stale entry to fall back on, cap BAT fetches tighter
// than the 30 s default so users don't wait that long just to be served
// cache. Sized to accommodate normal BAT response times (handshake is
// usually 1-3 s for matches-full; the body stream isn't bounded by this
// timer — see bat-fetch.ts) plus headroom. Too tight here re-creates the
// false-unreachable banner: 5 s was misclassifying healthy 3-4 s BAT
// handshakes as outages, then the 30 s circuit breaker propagated the
// false signal across subsequent requests. If nothing is cached, fall
// through to bat-fetch's default — better a slow real answer than a 500
// for a first-time visitor.
const BAT_TIMEOUT_WITH_FALLBACK_MS = 15_000

// BAT uses Buddhist-year YYYYMMDD ("25690504"). Some callers may pass ISO
// ("2026-05-04"). Normalize to ISO so date comparisons are valid.
function toIsoDate(raw: string): string {
  if (/^\d{8}$/.test(raw)) {
    const by = parseInt(raw.slice(0, 4), 10)
    return `${by - 543}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`
  }
  return raw.slice(0, 10)
}

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  'Accept': 'text/html, */*; q=0.01',
  'X-Requested-With': 'XMLHttpRequest',
}

// Match player IDs of a schedule MatchEntry, sorted and joined — same shape
// as the keys produced by parseBracketSiblings, so the two can be compared.
function matchPlayerKey(m: MatchEntry): string {
  return [...m.team1, ...m.team2]
    .map((p) => p.playerId)
    .filter(Boolean)
    .sort()
    .join(',')
}

import { selectTbdCandidates } from '@/lib/tbdOpponents'

// For each unique drawNum in `groups`, pull the bracket from cache (or fetch
// it), extract sibling pairs AND feeder candidates, and stamp
// `siblingPlayerIds` + `tbdOpponents` onto each schedule match. Failures per
// draw are swallowed so one broken bracket doesn't sink the whole schedule.
async function enrichBracketContext(
  tournamentId: string,
  groups: MatchScheduleGroup[],
): Promise<void> {
  const drawNums = new Set<string>()
  for (const g of groups) {
    for (const m of g.matches) {
      if (m.drawNum) drawNums.add(m.drawNum)
    }
  }
  if (drawNums.size === 0) return

  const siblingByDraw = new Map<string, Map<string, string>>()
  const feederByDraw = new Map<string, Map<string, MatchPlayer[][][]>>()
  const nextByDraw = new Map<string, Map<string, string>>()
  const nextRoundByDraw = new Map<string, Map<string, string>>()
  const resultsByDraw = new Map<string, { known: Set<string>; decided: Set<string> }>()

  // A finished tournament's brackets live on disk until someone opens it;
  // without this the lookups below would refetch every draw from BAT.
  await ensureBracketsLoaded(tournamentId)

  await Promise.all(
    Array.from(drawNums).map(async (drawNum) => {
      try {
        const key = makeBracketKey(tournamentId, drawNum)
        // Waits on BAT only when there is no HTML at all (cold start, never
        // prewarmed); an old bracket is used as it is and refreshed behind the
        // request, so a SignalR-triggered /api/matches?fresh=1 costs BAT at
        // most one fetch per draw per TTL.
        const html = await bracketHtmlForSchedule(tournamentId, drawNum)
        if (!html) return

        const bracketTs = bracketCache.get(key)?.ts ?? 0

        // Siblings (existing).
        // Siblings, feeders and same-day next matches all come out of one
        // parse of the bracket, redone only when the bracket itself changes
        // (its `ts` moves). Results are remembered even when empty, so a draw
        // with nothing to offer is not parsed again on every request.
        let sibling = siblingLookupCache.get(key)
        let feeder = feederLookupCache.get(key)
        let next = nextLookupCache.get(key)
        let results = resultLookupCache.get(key)
        if (sibling?.ts !== bracketTs || feeder?.ts !== bracketTs || next?.ts !== bracketTs || !next.rounds || results?.ts !== bracketTs) {
          const context = parseBracketContext(html)
          sibling = { lookup: new Map<string, string>(), ts: bracketTs }
          for (const p of context.siblings) sibling.lookup.set(p.players.join(','), p.siblingPlayers.join(','))
          feeder = { lookup: new Map<string, MatchPlayer[][][]>(), ts: bracketTs }
          for (const e of context.feeders) feeder.lookup.set(e.players.join(','), e.childMatches)
          const rounds = new Map<string, string>()
          for (const e of context.winnerRounds ?? []) rounds.set(e.players.join(','), e.round)
          next = { lookup: new Map<string, string>(), rounds, ts: bracketTs }
          for (const e of context.nextMatches) {
            if (e.sameDay) next.lookup.set(e.players.join(','), e.nextTime)
          }
          results = { known: new Set<string>(), decided: new Set<string>(), ts: bracketTs }
          for (const r of context.results) {
            const matchKey = r.players.join(',')
            results.known.add(matchKey)
            if (r.decided) results.decided.add(matchKey)
          }
          siblingLookupCache.set(key, sibling)
          feederLookupCache.set(key, feeder)
          nextLookupCache.set(key, next)
          resultLookupCache.set(key, results)
        }
        if (results.known.size > 0) resultsByDraw.set(drawNum, results)
        if (sibling.lookup.size > 0) siblingByDraw.set(drawNum, sibling.lookup)
        if (feeder.lookup.size > 0) feederByDraw.set(drawNum, feeder.lookup)
        if (next.lookup.size > 0) nextByDraw.set(drawNum, next.lookup)
        if (next.rounds?.size) nextRoundByDraw.set(drawNum, next.rounds)
      } catch {
        // ignore — this draw just won't have sibling/feeder info
      }
    }),
  )

  // A match the schedule shows as finished but the bracket still shows as
  // unplayed means the bracket is behind: refresh it now (in the background)
  // so it follows the scores instead of waiting out its TTL.
  resultsByDraw.forEach((bracket, drawNum) => {
    const decided = groups.flatMap((g) => g.matches)
      .filter((m) => m.drawNum === drawNum && m.winner !== null)
      .map(matchPlayerKey)
      .filter(Boolean)
    for (const matchKey of resultsBracketLacks(decided, bracket)) {
      refreshBracketForResult(tournamentId, drawNum, matchKey)
    }
  })

  for (const g of groups) {
    for (const m of g.matches) {
      if (!m.drawNum) continue
      const key = matchPlayerKey(m)
      if (!key) continue

      const siblingLookup = siblingByDraw.get(m.drawNum)
      if (siblingLookup) {
        const sibling = siblingLookup.get(key)
        if (sibling) m.siblingPlayerIds = sibling
      }

      // Only a match still to be decided has a "next if they win".
      const nextTime = m.winner === null ? nextByDraw.get(m.drawNum)?.get(key) : undefined
      if (nextTime) m.winnerNextTime = nextTime
      const nextRound = m.winner === null && !m.walkover && !m.retired ? nextRoundByDraw.get(m.drawNum)?.get(key) : undefined
      if (nextRound) m.winnerNextRound = nextRound

      const feederLookup = feederByDraw.get(m.drawNum)
      if (feederLookup) {
        const onlyOneSideEmpty =
          (m.team1.length === 0) !== (m.team2.length === 0)
        if (onlyOneSideEmpty) {
          const childMatches = feederLookup.get(key)
          if (childMatches) {
            const populated = m.team1.length > 0 ? m.team1 : m.team2
            const candidates = selectTbdCandidates(populated, childMatches)
            if (candidates) m.tbdOpponents = candidates
          }
        }
      }
    }
  }
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url)
  const tournamentId = searchParams.get('tournament')
  const date = searchParams.get('date')

  if (!tournamentId) {
    return NextResponse.json({ error: 'tournament param required' }, { status: 400 })
  }
  // Both go into the address asked of BAT below.
  if (!isTournamentId(tournamentId)) return badParam('tournament must be a tournament id')
  if (date !== null && !isScheduleDate(date)) return badParam('date must be YYYYMMDD or YYYY-MM-DD')

  try {
    if (date) {
      // Three-tier read on a per-day request:
      //   1. Disk cache — written once a day's matches are all final, never
      //      expires. Survives restarts and is shared across PM2 workers.
      //   2. In-memory Map (60 s TTL) — absorbs bursts within a single worker.
      //   3. BAT fetch — last resort, also primes both caches above.
      //
      // fresh=1 bypasses 1 & 2. Used by the SignalR refetch on live-match
      // completion so the post-completion fetch doesn't see the pre-completion
      // snapshot.
      const wantsFresh = searchParams.get('fresh') === '1'
      const todayIso = getTodayIso()
      const dateIso = toIsoDate(date)
      // Upper-case the id so requests differing only in casing share one entry
      // and the background warmer (which seeds with canonical upper-case ids)
      // is actually hit — same normalization as the full-schedule memcache.
      const memKey = `${tournamentId.toUpperCase()}:${dateIso}`

      // Anyone can send fresh=1, as often as they like, and each one used to
      // cost BAT a request. The server's own warmer (it carries the server
      // token) is always obeyed; a visitor's is obeyed once every few seconds
      // per day. A visitor held back joins the fresh read already under way
      // if there is one, and otherwise is served from the cache below — which
      // the read that used up the allowance has just refilled.
      //
      // Asking BAT is also what the per-address limit counts (lib/rate-limit),
      // so a visitor over it is not given a fresh read either — and does not
      // use up the allowance the next visitor's fresh read would have had.
      const mayAskBat = upstreamGate(request, 'matches')
      const fresh = wantsFresh && (
        isInternalRequest(request) ||
        (publicFreshGate.ready(memKey, Date.now()) && mayAskBat() && publicFreshGate.take(memKey, Date.now()))
      )
      if (wantsFresh && !fresh) {
        const shared = await freshInFlight.get(memKey)
        if (shared) return NextResponse.json(shared, { headers: { 'Cache-Control': 'no-store' } })
      }

      if (!fresh) {
        const disk = await readDayCache(tournamentId, dateIso)
        if (disk) {
          // X-Cache-Source: disk tells the client this is from a durable,
          // immutable pin (past day with every match resolved). The client
          // surfaces a small "Cached" badge so users know the page won't
          // change even if BAT goes down or comes back. See DiskCacheBadge.
          return NextResponse.json(disk, {
            headers: {
              'Cache-Control': 'public, s-maxage=86400, stale-while-revalidate=86400',
              'X-Cache-Source': 'disk',
            },
          })
        }
        const cached = matchesDayCache.get(memKey)
        if (cached && Date.now() - cached.ts < dayCacheTtlMs(dateIso, todayIso, cached.data)) {
          // An answer to fresh=1 is never one for a browser or proxy to keep.
          return NextResponse.json(cached.data, {
            headers: { 'Cache-Control': wantsFresh ? 'no-store' : 'public, s-maxage=60, stale-while-revalidate=60' },
          })
        }
      }

      const ref = resolveRef(tournamentId) ?? { id: tournamentId.toUpperCase(), provider: 'bat' as const }
      const ttl = dateIso > todayIso ? 600 : dateIso < todayIso ? 3600 : 60

      // Circuit breaker: if BAT failed for this key in the last 30 s, serve
      // the stale mem-cache copy immediately instead of waiting on another
      // certain-to-fail upstream call. Only short-circuits when we actually
      // have something to serve — otherwise we'd still need the BAT attempt
      // to know what to return.
      const memEntryForBackoff = matchesDayCache.get(memKey)
      if (inBackoff(memKey) && memEntryForBackoff) {
        console.log(`[matches] backoff serve day tournament=${tournamentId} date=${dateIso}`)
        return NextResponse.json(memEntryForBackoff.data, { headers: staleHeaders() })
      }

      // Nothing in the cache answered, so BAT is next. A visitor over the
      // limit gets the copy on hand instead, however old — plainly, with no
      // "BAT is unreachable" flag, since BAT is not the problem — or a 429.
      if (!mayAskBat()) {
        return memEntryForBackoff
          ? NextResponse.json(memEntryForBackoff.data, { headers: { 'Cache-Control': 'no-store' } })
          : tooManyRequests()
      }

      // Let the visitors who ask for this day fresh while this read runs
      // share its answer (see freshInFlight).
      let settleFresh: (data: DayData | null) => void = () => undefined
      if (fresh) {
        const pending = new Promise<DayData | null>((resolve) => {
          settleFresh = (d) => {
            if (freshInFlight.get(memKey) === pending) freshInFlight.delete(memKey)
            resolve(d)
          }
        })
        freshInFlight.set(memKey, pending)
      }

      let data: DayData
      try {
        if (ref.provider !== 'bat') {
          data = await fetchDayMatchGroups(tournamentId, dateIso)
        } else if (isKnownLegacyOnly(tournamentId)) {
          // Already known to live on the old pages, so skip the modern probe:
          // it only redirects, and BAT is unreliable about serving it.
          const legacy = await fetchLegacyMatches(tournamentId, date)
          data = { groups: legacy?.groups ?? [] }
        } else {
          const url = `https://bat.tournamentsoftware.com/tournament/${tournamentId}/Matches/MatchesInDay?date=${date}`
          // Always no-store. Next's data cache here has been observed to capture
          // an empty BAT response and serve it for hours despite the revalidate
          // window elapsing (SAT NSDF "tomorrow's schedule missing" incident).
          // The in-memory `matchesDayCache` above is our cache layer: clear TTL
          // semantics, resets on reload, and we control invalidation.
          //
          // Adaptive timeout: if mem-cache has a fallback, cap BAT at 5 s so
          // users see the stale copy quickly instead of waiting the full 30 s
          // default just to time out. Without a fallback, keep the longer
          // default — a first-time visitor benefits more from a slow-but-real
          // answer than from a 500.
          const timeoutMs = memEntryForBackoff ? BAT_TIMEOUT_WITH_FALLBACK_MS : undefined
          const res = await batFetch('matches-day', url, {
            headers: { ...HEADERS, 'Referer': `https://bat.tournamentsoftware.com/tournament/${tournamentId}/matches` },
            cache: 'no-store',
            timeoutMs,
          })
          if (!res.ok) throw new Error(`HTTP ${res.status}`)
          const dayHtml = await res.text()
          if (isLegacyOnlyResponse(res.url, dayHtml)) {
            // Legacy-only event (see lib/legacy-scraper.ts): one day per page
            // on legacymatches.aspx. No bracket context — that enrichment
            // reads modern bracket markup these events don't have.
            markLegacyOnly(tournamentId)
            const legacy = await fetchLegacyMatches(tournamentId, date)
            data = { groups: legacy?.groups ?? [] }
          } else {
            data = parseMatchesPartial(dayHtml)
            await enrichBracketContext(tournamentId, data.groups)
          }
        }
        // Fetch succeeded — BAT is healthy again, clear any stale backoff
        // so future calls aren't suppressed.
        clearBatFailure(memKey)
        // Before any cache write below, so every stored copy carries the times.
        await stampResultTimes(tournamentId, dateIso, data.groups)
        settleFresh(data)
      } catch (err) {
        settleFresh(null)
        // BAT (or another upstream) failed. Mark the key as failing so
        // subsequent requests within the backoff window skip BAT entirely. If we
        // have ANY previous answer in mem-cache — even one that's past TTL
        // or from a fresh=1 request the user explicitly wanted to bypass —
        // serving that stale copy beats a 500 that empties the schedule
        // view. The X-Stale-Cache header tells the client to surface the
        // "BAT is unreachable" banner.
        markBatFailure(memKey)
        const message = err instanceof Error ? err.message : 'unknown'
        const stale = matchesDayCache.get(memKey)
        if (stale) {
          console.log(`[matches] stale fallback day tournament=${tournamentId} date=${dateIso} err=${message}`)
          return NextResponse.json(stale.data, { headers: staleHeaders() })
        }
        // Nothing in memory (the app restarted during the outage): the copy
        // kept on disk. Held in memory from here with ts 0 — always past its
        // TTL — so the breaker above serves it and BAT is still retried.
        const saved = await readLastGoodDay(tournamentId, dateIso)
        if (saved) {
          matchesDayCache.set(memKey, { data: saved, ts: 0 })
          console.log(`[matches] disk fallback day tournament=${tournamentId} date=${dateIso} err=${message}`)
          return NextResponse.json(saved, { headers: staleHeaders() })
        }
        throw err
      }

      // Skip the memcache write for an empty parse on a future-or-today day:
      // that's almost always a transient BAT hiccup and the 10-min future-day
      // TTL would otherwise stick "no matches" across reloads (the SAT NSDF
      // symptom that the cache:'no-store' fix only solved for Next's data
      // cache, not this in-process Map).
      if (shouldMemcacheDayResult(data, dateIso, todayIso)) {
        matchesDayCache.set(memKey, { data, ts: Date.now() })
        void writeLastGoodDay(tournamentId, dateIso, data)
      }

      // Persist days that are fully resolved. Only past days are eligible:
      // pinning *today* on the first apparently-complete read is wrong because
      // BAT publishes matches in waves through the day — the morning session
      // can pass isDayComplete() while the afternoon set isn't published yet,
      // which freezes stats on a partial snapshot for the rest of the day.
      // Future days are excluded for the same reason (sparsely-published).
      if (dateIso < todayIso && isDayComplete(data)) {
        void writeDayCache(tournamentId, dateIso, data)
      }

      // An empty parse for a future-or-today day is treated as transient by
      // the memcache gate above; send it with no-store too so browser/CDN
      // don't independently pin the empty response for s-maxage seconds while
      // our memcache correctly retries.
      const cacheable = !wantsFresh && shouldMemcacheDayResult(data, dateIso, todayIso)
      return NextResponse.json(data, {
        headers: cacheable
          ? { 'Cache-Control': `public, s-maxage=${ttl}, stale-while-revalidate=${ttl}` }
          : { 'Cache-Control': 'no-store' },
      })
    } else {
      // Three-tier read for the day list + current-day groups:
      //   1. Disk full-cache — written for tournaments where every day is
      //      strictly before today (immutable schedule). Survives restarts.
      //   2. In-memory Map (60 s TTL) — absorbs bursts within one worker.
      //   3. BAT fetch — last resort. ~1.3 MB HTML, 3-5 s.
      const todayIso = getTodayIso()

      const fullDisk = await readFullCache(tournamentId)
      if (fullDisk) {
        // Disk-pinned full schedule means every day is in the past —
        // immutable. Same X-Cache-Source signal as the day branch.
        return NextResponse.json(fullDisk, { headers: { 'X-Cache-Source': 'disk' } })
      }

      const cached = getMatchesFull(tournamentId)
      if (cached && Date.now() - cached.ts < MATCHES_FULL_TTL_MS) {
        return NextResponse.json(cached.data)
      }

      const fullRef = resolveRef(tournamentId) ?? { id: tournamentId.toUpperCase(), provider: 'bat' as const }

      // Same circuit-breaker shape as the day branch. The full-schedule key
      // is just the tournamentId so any failure pauses BAT for the whole
      // tournament's full route for the backoff window.
      const fullMemEntry = getMatchesFull(tournamentId)
      if (inBackoff(tournamentId) && fullMemEntry) {
        console.log(`[matches] backoff serve full tournament=${tournamentId}`)
        return NextResponse.json(fullMemEntry.data, { headers: staleHeaders() })
      }

      // As in the day branch: over the limit means the copy on hand or a 429.
      if (!allowUpstream(request, 'matches')) {
        return fullMemEntry
          ? NextResponse.json(fullMemEntry.data, { headers: { 'Cache-Control': 'no-store' } })
          : tooManyRequests()
      }

      let data: import('@/lib/types').MatchesData
      try {
        if (fullRef.provider !== 'bat') {
          const result = await providerFor(fullRef).getMatchesFull(fullRef)
          if (!result) throw new Error('Provider returned no matches data')
          data = result
        } else if (isKnownLegacyOnly(tournamentId)) {
          // Known legacy-only: straight to matches.aspx, same reasoning as
          // the day branch above.
          const legacy = await fetchLegacyMatches(tournamentId)
          if (!legacy) throw new Error('legacy matches page returned nothing')
          data = legacy
        } else {
          const url = `https://bat.tournamentsoftware.com/tournament/${tournamentId}/matches`
          // Same adaptive-timeout policy as the day branch.
          const timeoutMs = fullMemEntry ? BAT_TIMEOUT_WITH_FALLBACK_MS : undefined
          const res = await batFetch('matches-full', url, { headers: HEADERS, cache: 'no-store', timeoutMs })
          if (!res.ok) throw new Error(`HTTP ${res.status}`)
          const fullHtml = await res.text()
          if (isLegacyOnlyResponse(res.url, fullHtml)) {
            // Legacy-only event: the day list and the current day's ties both
            // come off matches.aspx (see lib/legacy-scraper.ts).
            markLegacyOnly(tournamentId)
            const legacy = await fetchLegacyMatches(tournamentId)
            if (!legacy) throw new Error('legacy matches page returned nothing')
            data = legacy
          } else {
            data = parseMatchesFull(fullHtml)
          }
        }
        clearBatFailure(tournamentId)
      } catch (err) {
        // Same stale-on-error policy as the day branch: if mem-cache holds a
        // previous schedule for this tournament, return it with X-Stale-Cache
        // so the client surfaces the unreachable banner. Disk-pinned past
        // tournaments already short-circuit above; this guards active ones.
        markBatFailure(tournamentId)
        const message = err instanceof Error ? err.message : 'unknown'
        const stale = getMatchesFull(tournamentId)
        if (stale) {
          console.log(`[matches] stale fallback full tournament=${tournamentId} err=${message}`)
          return NextResponse.json(stale.data, { headers: staleHeaders() })
        }
        // As in the day branch: the copy on disk, for a restart mid-outage.
        const saved = await readLastGoodFull(tournamentId)
        if (saved) {
          setMatchesFull(tournamentId, saved, 0)
          console.log(`[matches] disk fallback full tournament=${tournamentId} err=${message}`)
          return NextResponse.json(saved, { headers: staleHeaders() })
        }
        throw err
      }
      // A 200 that parses to no days AND no groups is a degraded response, not
      // a schedule (see shouldPersistFullResult). Never let it become cached
      // truth: serve whatever good copy we already hold, and if we hold none,
      // return the empty result without recording it. Writing one as last-good
      // is what blanked เทศบาลนครนครสวรรค์ for every visitor on 2026-10-21.
      if (!shouldPersistFullResult(data)) {
        const known = getMatchesFull(tournamentId)?.data ?? await readLastGoodFull(tournamentId)
        if (known) {
          console.log(`[matches] empty full parse ignored tournament=${tournamentId}`)
          return NextResponse.json(known, { headers: staleHeaders() })
        }
        return NextResponse.json(data)
      }

      // Sibling enrichment is skipped on the full-schedule path — it costs an
      // extra BAT round-trip per draw (2-5 s on cold tournaments) and the
      // client backfills siblings by immediately fetching the per-day endpoint
      // for `currentDate`, which does run enrichBracketContext.
      setMatchesFull(tournamentId, data)
      void writeLastGoodFull(tournamentId, data)
      void persistMetaIfChanged(tournamentId, data)

      if (isAllPast(data, todayIso)) {
        void writeFullCache(tournamentId, data)
      }

      return NextResponse.json(data)
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error'
    return NextResponse.json({ error: `Could not load matches: ${message}` }, { status: 500 })
  }
}
