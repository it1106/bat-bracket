'use client'

import { useState, useRef, useCallback, useEffect, useMemo } from 'react'
import BracketCanvas from '@/components/BracketCanvas'
import EventBundleView from '@/components/EventBundleView'
import MatchSchedule, { matchesQuery } from '@/components/MatchSchedule'
import PlayerSearchBox from '@/components/PlayerSearchBox'
import { findPlayerSchedule, playerNameKey, type DaySchedules } from '@/lib/playerSchedule'
import { readPlayerScheduleDay } from '@/lib/playerScheduleDays'
import PlayerModal from '@/components/PlayerModal'
import { exportBracketAsJpg } from '@/components/ExportButton'
import H2HModal from '@/components/H2HModal'
import PathToFinalModal from '@/components/PathToFinalModal'
import { usePathTarget } from '@/lib/usePathTarget'
import FollowingList from '@/components/FollowingList'
import SiteNewsSwitch from '@/components/SiteNewsSwitch'
import { usePushFollows } from '@/lib/push/PushFollowsContext'
import CustomTabModal from '@/components/CustomTabModal'
import CustomTabButton from '@/components/CustomTabButton'
import Link from 'next/link'
import { useLongPress } from '@/lib/useLongPress'
import { areAllDrawsUnentered, isAwaitingBracketPublication, isDrawWithoutEntries } from '@/lib/bracket-state'
import { usePointerReorder } from '@/lib/usePointerReorder'
import { schedulePollUrl } from '@/lib/schedulePoll'
import StaleCacheBanner from '@/components/StaleCacheBanner'
import { noteBatDownSince } from '@/lib/batDownSince'
import DiskCacheBadge from '@/components/DiskCacheBadge'
import OnlinePill from '@/components/OnlinePill'
import DisplaySettingsMenu from '@/components/DisplaySettingsMenu'
import MyMatches from '@/components/MyMatches'
import type { MyMatch } from '@/lib/myMatches'
import type { PlayerFollow } from '@/lib/push/types'
import TournamentLanding from '@/components/TournamentLanding'
import ShareViewButton from '@/components/ShareViewButton'
import AlertBell from '@/components/AlertBell'
import { buildUrlSearch, parseUrlState } from '@/lib/urlState'
import {
  getAlerts,
  dismissAlerts,
  recordTournamentSnapshot,
  recordScheduleSnapshot,
  recordRankingSnapshot,
  type AlertItem,
} from '@/lib/alerts'
import ScrollToTopButton from '@/components/ScrollToTopButton'
import {
  loadCustomTabs,
  addCustomTab,
  updateCustomTab,
  deleteCustomTab,
  reorderCustomTabs,
  MAX_CUSTOM_TABS,
  type CustomTab,
} from '@/lib/customTab'
import { useLanguage } from '@/lib/LanguageContext'
import { longRoundL } from '@/lib/i18n'
import { useTheme } from '@/lib/ThemeContext'
import { useLiveScore } from '@/lib/useLiveScore'
import { matchLiveCourt, mergeLiveView, type LiveJoinDiag } from '@/lib/live-score'
import {
  andPrefix,
  candidatesFromBracketHtml,
  candidatesFromMatches,
  currentTerm,
  type Suggestion,
} from '@/lib/searchSuggestions'
import { setPersonProps, track } from '@/lib/analytics'
import { getTodayIso } from '@/lib/today'
import { usePlayerNameSuggestions } from '@/lib/usePlayerNameSuggestions'
import { usePlayerTournamentFilter } from '@/lib/usePlayerTournamentFilter'
import { tournamentLabel } from '@/lib/tournamentLabel'
import { groupOlderEvents } from '@/lib/olderEventGroups'
import {
  readScoreboardEntry, writeScoreboardEntry, restoreMatchAnchor,
  type MatchAnchor, type MatchDetail, type ScoreboardEntry, type ScheduleView,
} from '@/lib/scoreboardHistory'
import type { BracketData, ApiError, TournamentInfo, DrawInfo, MatchDay, MatchScheduleGroup, MatchesData, PlayerProfile, H2HData, MatchEntry, EventBundle, TournamentOverview, SeedEvent } from '@/lib/types'

// Sentinel <option> value for the dropdown's "Show older events…" entry.
const SHOW_OLDER_VALUE = '__show-older__'

function isApiError(data: unknown): data is ApiError {
  return typeof data === 'object' && data !== null && 'error' in data
}

// Dropdown label: tournament name with the BAT level appended as e.g. "(L2)",
// only when a positive level is known. BWF/unknown entries render bare.
async function safeJson(res: Response): Promise<unknown> {
  const text = await res.text()
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(res.ok ? 'Unexpected server response' : `Server error (${res.status}) — please try again`)
  }
}

/** How often an open bracket checks the server for a newer picture. */
const BRACKET_POLL_MS = 60_000

// /api/matches stamps X-Stale-Cache: 1 when it served a cached copy because
// the BAT upstream was unreachable. Inspect once per successful response so
// the banner can flip on/off in real time without polling. Non-OK responses
// leave the prior signal alone — we don't have fresh data and don't want to
// pretend BAT is fine just because our route returned 500.
function readStaleFlag(res: Response): boolean | null {
  if (!res.ok) return null
  noteBatDownSince(res)
  return res.headers.get('X-Stale-Cache') === '1'
}

// /api/matches and /api/draws stamp X-Cache-Source: disk when the response
// came from a durable disk pin (immutable past data — see DiskCacheBadge).
// Same null-on-error semantics as readStaleFlag so the badge doesn't flip
// off on a transient 500 that left the prior state genuine.
function readDiskCacheFlag(res: Response): boolean | null {
  if (!res.ok) return null
  return res.headers.get('X-Cache-Source') === 'disk'
}

// Background-fetches each future-day schedule so the day-tab dim/lit state
// reflects whether BAT has published matches for that date. Sequential to
// avoid a parallel burst; runs after first paint via requestIdleCallback.
// The /api/matches route caches future-day responses for 10 min, so across
// many visitors this collapses to ~96 BAT hits per future date per day.
function prefetchFutureDayHasMatches(
  tournamentId: string,
  days: MatchDay[],
  setDays: React.Dispatch<React.SetStateAction<MatchDay[]>>,
  onSnapshot: (next: MatchDay[]) => void,
  onStaleFlag: (stale: boolean) => void,
  // False once the reader has opened another tournament: its days would be
  // marked with this one's answers wherever the dates coincide.
  stillWanted: () => boolean,
) {
  if (typeof window === 'undefined') return
  const todayIso = getTodayIso()
  const future = days.filter((d) => d.dateIso && d.dateIso > todayIso)
  if (future.length === 0) return

  const run = async () => {
    for (const d of future) {
      if (!stillWanted()) return
      try {
        const { groups, response } = await readPlayerScheduleDay(tournamentId, d.date)
        if (!stillWanted()) return
        const stale = readStaleFlag(response)
        if (stale !== null) onStaleFlag(stale)
        setDays((prev) => {
          const next = prev.map((x) =>
            x.date === d.date ? { ...x, hasMatches: groups.length > 0 } : x,
          )
          onSnapshot(next)
          return next
        })
      } catch {}
    }
  }

  type IdleWindow = Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout?: number }) => number
  }
  const w = window as IdleWindow
  if (typeof w.requestIdleCallback === 'function') {
    w.requestIdleCallback(() => { void run() }, { timeout: 2000 })
  } else {
    window.setTimeout(() => { void run() }, 0)
  }
}

type ViewMode = 'overview' | 'bracket' | ScheduleView
type LinkedMatch = { tournament: string; day: string; key: string }

export default function Home() {
  const { lang, t } = useLanguage()
  const { theme, toggleTheme } = useTheme()
  const [tournaments, setTournaments] = useState<TournamentInfo[]>([])
  const [draws, setDraws] = useState<DrawInfo[]>([])
  const [selectedTournament, setSelectedTournament] = useState('')
  const [linkedMatch, setLinkedMatch] = useState<LinkedMatch | null>(null)
  // Done tournaments older than the 30-day window stay out of the dropdown
  // until asked for via its "Show older events…" entry. Per page load only.
  const [showOlderPast, setShowOlderPast] = useState(false)
  const tournamentSelectRef = useRef<HTMLSelectElement>(null)
  const [selectedDraw, setSelectedDraw] = useState('')
  const [bracketHtml, setBracketHtml] = useState('')
  // Named players in the drawn bracket; 0 means the draw's slots are published
  // but empty. Undefined until a bracket is fetched.
  const [bracketEntrants, setBracketEntrants] = useState<number | undefined>(undefined)
  const [eventBundle, setEventBundle] = useState<EventBundle | null>(null)
  // eventName → playoff drawNum, derived from `draws` once they load.
  // MatchSchedule uses this to deep-link round-robin matches into the bundle.
  const eventToPlayoffDrawNum: Record<string, string> = {}
  for (const d of draws) {
    if (d.isPlayoff && d.eventName) eventToPlayoffDrawNum[d.eventName] = d.drawNum
  }
  const [playerQuery, setPlayerQuery] = useState('')
  const lastSearchTrackedRef = useRef('')
  const [highlightResults, setHighlightResults] = useState(true)
  const [excludeCompleted, setExcludeCompleted] = useState(false)
  const [loadingTournaments, setLoadingTournaments] = useState(true)
  const [loadingDraws, setLoadingDraws] = useState(false)
  const [loadingBracket, setLoadingBracket] = useState(false)
  const [loadingMatches, setLoadingMatches] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [tournamentName, setTournamentName] = useState('')
  const [drawName, setDrawName] = useState('')
  const [fromRound, setFromRound] = useState(0)
  const [fromRoundName, setFromRoundName] = useState('')
  const [viewMode, setViewMode] = useState<ViewMode>('matches')
  const [historyDetail, setHistoryDetail] = useState<ScoreboardEntry | null>(null)
  const pendingBack = useRef(false)
  const [returnToMatch, setReturnToMatch] = useState<{ entry: ScoreboardEntry; revision: number } | null>(null)
  const restoredRevision = useRef(0)
  const [customTabs, setCustomTabs] = useState<CustomTab[]>([])
  const [activeCustomTabId, setActiveCustomTabId] = useState<string | null>(null)
  const [customModalOpen, setCustomModalOpen] = useState(false)
  const [customModalMode, setCustomModalMode] = useState<'create' | 'edit'>('create')
  const [customModalEditId, setCustomModalEditId] = useState<string | null>(null)
  const [customTabsEditMode, setCustomTabsEditMode] = useState(false)
  const [regulations, setRegulations] = useState('')
  const [overviewNotes, setOverviewNotes] = useState<string[]>([])
  const [seedEvents, setSeedEvents] = useState<SeedEvent[]>([])
  const [matchDays, setMatchDays] = useState<MatchDay[]>([])
  const [selectedDay, setSelectedDay] = useState('')
  const [scheduleUnpublished, setScheduleUnpublished] = useState(false)
  const [matchGroups, setMatchGroups] = useState<MatchScheduleGroup[]>([])
  const [playerClubMap, setPlayerClubMap] = useState<Record<string, string>>({})
  const [modalProfile, setModalProfile] = useState<PlayerProfile | null>(null)
  const [modalLoading, setModalLoading] = useState(false)
  const [h2hData, setH2hData] = useState<H2HData | null>(null)
  const { pathTarget, openPath, closePath } = usePathTarget(modalProfile?.playerId)
  const pushFollows = usePushFollows()
  const followedPlayers = useMemo(
    () => pushFollows.follows.filter((follow): follow is PlayerFollow => follow.kind === 'player'),
    [pushFollows.follows],
  )
  const tournamentNames = useMemo(
    () => Object.fromEntries(tournaments.map((x) => [x.id.toUpperCase(), x.name])),
    [tournaments],
  )
  const [h2hLoading, setH2hLoading] = useState(false)
  const bracketRef = useRef<HTMLDivElement>(null)
  const playerSearchRef = useRef<HTMLInputElement>(null)
  const lastScrollY = useRef(0)
  // The page asks for several things at once and lets the reader move on
  // before they answer. Each counter below goes up whenever the reader's
  // question changes; a request remembers the count it started with, and an
  // answer whose count is no longer current is for a question already left
  // behind and is dropped, not shown.
  //
  // Day: the day of the schedule on screen. A new tournament is a new day too.
  const dayRequestRef = useRef(0)
  // Tournament: everything loaded when one is opened.
  const tournamentRequestRef = useRef(0)
  // Bracket: the draw (or event bundle) on screen, at the round it is cut to.
  const bracketRequestRef = useRef(0)
  // The player panel and the head-to-head panel. Closing one counts as
  // moving on: an answer still on its way must not open it again.
  const playerRequestRef = useRef(0)
  const h2hRequestRef = useRef(0)
  const pendingJumpRef = useRef<{ tournamentId: string; drawNum: string; roundName: string } | null>(null)
  const autoSelectedTournamentRef = useRef(false)
  const urlSyncReadyRef = useRef(false)
  const pendingUrlDrawRef = useRef('')
  const playerCacheRef = useRef<Map<string, { data: PlayerProfile; at: number }>>(new Map())
  const h2hCacheRef = useRef<Map<string, { data: H2HData; at: number }>>(new Map())
  const searchHelpRef = useRef<HTMLSpanElement>(null)
  const [headerVisible, setHeaderVisible] = useState(true)
  const [searchHelpOpen, setSearchHelpOpen] = useState(false)
  const [alerts, setAlerts] = useState<AlertItem[]>([])
  // True when the most-recent /api/matches response carried X-Stale-Cache.
  // Cleared on the next successful response that doesn't carry the header.
  // See readStaleFlag() and StaleCacheBanner.
  const [staleCache, setStaleCache] = useState(false)
  // True when the most-recent /api/matches or /api/draws response carried
  // X-Cache-Source: disk (immutable past data served from durable pin).
  // See readDiskCacheFlag() and DiskCacheBadge.
  const [diskCache, setDiskCache] = useState(false)
  // Tracks { courtKey: matchId } from the SignalR feed so we can detect
  // when a previously-live match completes (court drops or matchId changes)
  // and refetch the schedule — the scrape doesn't auto-refresh.
  const prevLiveMatchIdsRef = useRef<Map<string, number>>(new Map())
  const liveRefetchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const liveGate = matchGroups.some((g) => g.matches.some((m) => m.nowPlaying))

  // Selected tournament's entry. Also used for the "official page" link next to
  // the selector; officialUrl is absent for BWF events not yet resolved in the
  // sidecar, so that link only renders when a URL is actually known. Declared
  // here rather than beside the link because useLiveScore below needs the
  // provider.
  const selectedTournamentInfo = tournaments.find((tn) => tn.id === selectedTournament)
  // BWF stores its own member ids on the schedule, so the live feed has to be
  // read out of P*MEMID rather than P*ID; and a BWF court is recycled to the
  // next match ~30-50 s after a result, so the finished scoreline is held until
  // the schedule catches up. Both are off for BAT, whose behaviour is unchanged.
  // See docs/superpowers/specs/2026-12-09-bwf-live-scores-design.md.
  const isBwf = selectedTournamentInfo?.provider === 'bwf'
  const liveView = useLiveScore(selectedTournament || null, liveGate, {
    idField: isBwf ? 'memid' : 'id',
    holdFinals: isBwf,
  })
  // Courts actually in play. Anything that treats a court appearing or
  // disappearing as an event must use this, never the merged view: a held
  // final entering or expiring would otherwise look like a completion and fire
  // a spurious fresh=1 refetch (and rank a finished match as on-court).
  const liveCourts = liveView.courts
  // Scorelines to render: live courts plus held finals. Named for the merge
  // so it cannot be confused with liveCourts above, or with MatchSchedule's
  // liveCourts prop, which is live-only.
  const mergedLiveByCourt = useMemo(() => mergeLiveView(liveView), [liveView])

  const liveGroups: MatchScheduleGroup[] = matchGroups
    .map((g) => {
      const matches = g.matches.filter((m) => matchLiveCourt(m, mergedLiveByCourt) !== null)
      if (g.type === 'time') return { type: 'time' as const, time: g.time, matches }
      return { type: 'court' as const, court: g.court, matches }
    })
    .filter((g) => g.matches.length > 0)
  const liveMatchCount = liveGroups.reduce((n, g) => n + g.matches.length, 0)
  const hasLiveData = liveMatchCount > 0

  const [playerDays, setPlayerDays] = useState<{
    key: string; schedules: DaySchedules; status: 'loading' | 'ready' | 'partial'
  }>({ key: '', schedules: {}, status: 'loading' })
  const shouldLoadPlayerDays = viewMode === 'matches' && playerQuery.trim().length >= 2
  // Match-day availability updates independently; only a changed list of
  // dates should restart the lookup. Read upcoming days before older days.
  const todayIsoForSearch = getTodayIso()
  const scanDateKey = [...matchDays].sort((a, b) => {
    const aPast = a.dateIso < todayIsoForSearch, bPast = b.dateIso < todayIsoForSearch
    return Number(aPast) - Number(bPast) || (aPast ? b.dateIso.localeCompare(a.dateIso) : a.dateIso.localeCompare(b.dateIso))
  }).map(d => d.date).join(',')
  const playerDaysKey = [selectedTournament, scanDateKey].join(':')
  useEffect(() => {
    if (!selectedTournament || !scanDateKey || !shouldLoadPlayerDays) return
    let cancelled = false
    const timer = setTimeout(async () => {
      const schedules: DaySchedules = {}
      let partial = false
      setPlayerDays({ key: playerDaysKey, schedules: {}, status: 'loading' })
      // Small sequential scan, shared with the existing date prefetch. Start
      // only when somebody searches; do not fan out on the landing page.
      for (const date of scanDateKey.split(',')) {
        if (cancelled) return
        try {
          const { groups, response } = await readPlayerScheduleDay(selectedTournament, date)
          schedules[date] = groups
          if (response.headers.get('X-Stale-Cache') === '1') partial = true
        } catch { partial = true }
        if (!cancelled) setPlayerDays({ key: playerDaysKey, schedules: { ...schedules }, status: 'loading' })
      }
      if (!cancelled) setPlayerDays({ key: playerDaysKey, schedules, status: partial ? 'partial' : 'ready' })
    }, 250)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [selectedTournament, scanDateKey, playerDaysKey, shouldLoadPlayerDays])

  const otherSchedules = playerDays.key === playerDaysKey ? playerDays.schedules : undefined
  const allDayGroups = useMemo(() => ({
    ...otherSchedules,
    ...(selectedDay && selectedDay !== 'stats' && !loadingMatches ? { [selectedDay]: matchGroups } : {}),
  }), [otherSchedules, selectedDay, loadingMatches, matchGroups])
  const tournamentSearchCandidates = useMemo(
    () => candidatesFromMatches(...Object.values(allDayGroups).flatMap(groups => groups.map(g => g.matches)))
      .filter(hit => hit.kind === 'player' || hit.kind === 'country'),
    [allDayGroups],
  )
  const exactPlayer = tournamentSearchCandidates.find(
    hit => hit.kind === 'player' && playerNameKey(hit.value) === playerNameKey(playerQuery),
  )
  const nextPlayerSchedule = useMemo(() => exactPlayer
    ? findPlayerSchedule(matchDays, allDayGroups, exactPlayer.value, getTodayIso(),
      (match, day) => day.date === selectedDay && matchLiveCourt(match, mergedLiveByCourt) !== null)
    : undefined, [exactPlayer, matchDays, allDayGroups, selectedDay, mergedLiveByCourt])

  // The schedule can suggest players from other dates; compound filters,
  // live results, and brackets still use candidates in their own view.
  const bracketCandidates = useMemo(() => candidatesFromBracketHtml(bracketHtml), [bracketHtml])
  // Already-typed AND groups ("BS U15 & " in "BS U15 & som") narrow the view
  // first, so the list never offers a name that the rest of the query excludes.
  const searchPrefix = andPrefix(playerQuery)
  // Tournaments to keep in the dropdown for the players named in the search
  // box: finished ones they played in, running/upcoming ones they entered.
  // Null when the query names no player.
  const openTournamentIds = useMemo(
    () => tournaments.filter((tn) => !tn.done).map((tn) => tn.id.toUpperCase()).slice(0, 30),
    [tournaments],
  )
  const playerTournamentIds = usePlayerTournamentFilter(playerQuery, openTournamentIds)
  // With no tournament open there are no matches to suggest names from, so
  // the box suggests players from the cross-tournament index instead.
  const indexNameSuggestions = usePlayerNameSuggestions(currentTerm(playerQuery).text, !selectedTournament)
  const searchCandidates: Suggestion[] = useMemo(() => {
    if (viewMode === 'bracket') {
      // A bracket is one draw, highlighted with a flat OR over the query, so
      // there is nothing to narrow and no event type worth suggesting.
      return eventBundle
        ? candidatesFromMatches(...eventBundle.groups.map((g) => g.matches))
        : bracketCandidates
    }
    const crossDate = viewMode === 'matches' && !searchPrefix
    const all = (viewMode === 'live' ? liveGroups : matchGroups).flatMap((g) => g.matches)
    const shown = all.filter(
      (m) =>
        (!searchPrefix || matchesQuery(m, searchPrefix, playerClubMap)) &&
        (!excludeCompleted || m.winner === null),
    )
    return crossDate ? [...candidatesFromMatches(shown), ...tournamentSearchCandidates] : candidatesFromMatches(shown)
    // liveGroups is derived from matchGroups + mergedLiveByCourt on every render,
    // so depend on those rather than on the new array it returns.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewMode, matchGroups, mergedLiveByCourt, eventBundle, bracketCandidates, searchPrefix, playerClubMap, excludeCompleted, tournamentSearchCandidates])

  useEffect(() => {
    if (viewMode === 'live' && !hasLiveData) setViewMode('matches')
  }, [viewMode, hasLiveData])

  // Refetch the day's matches whenever SignalR signals a match completion:
  // either a court drops out of the feed, or a court's matchId changes
  // (new match took the same court). Debounced so the scraper has time to
  // see the new state on the source site.
  useEffect(() => {
    const prev = prevLiveMatchIdsRef.current
    const next = new Map<string, number>()
    let completion = false
    liveCourts.forEach((court, key) => {
      next.set(key, court.matchId)
      const prevId = prev.get(key)
      if (prevId !== undefined && prevId !== court.matchId) completion = true
    })
    prev.forEach((_id, key) => {
      if (!next.has(key)) completion = true
    })
    prevLiveMatchIdsRef.current = next
    if (!completion || !selectedTournament || !selectedDay || selectedDay === 'stats') return
    if (liveRefetchTimerRef.current) clearTimeout(liveRefetchTimerRef.current)
    liveRefetchTimerRef.current = setTimeout(async () => {
      // The cleanup below stops a timer that has not fired; once the request
      // is on its way only this can tell that the reader changed day.
      const request = dayRequestRef.current
      try {
        const res = await fetch(`/api/matches?tournament=${encodeURIComponent(selectedTournament)}&date=${selectedDay}&fresh=1`)
        const data = await safeJson(res)
        if (request !== dayRequestRef.current) return
        const stale = readStaleFlag(res)
        if (stale !== null) setStaleCache(stale)
        if (!isApiError(data)) {
          const md = data as Pick<MatchesData, 'groups' | 'scheduleUnpublished'>
          setMatchGroups(md.groups)
          setScheduleUnpublished(stale === false && md.scheduleUnpublished === true)
        }
      } catch { /* ignore — next completion will retry */ }
    }, 5000)
    return () => {
      if (liveRefetchTimerRef.current) {
        clearTimeout(liveRefetchTimerRef.current)
        liveRefetchTimerRef.current = null
      }
    }
  }, [liveCourts, selectedTournament, selectedDay])

  // Why a BWF court was or was not joined. Both failure modes of the event
  // guard are otherwise silent: a draw code that differs refuses the court and
  // the match shows nothing, and a draw code that is blank on either side turns
  // the guard off and leaves the join resting on player id alone — the one way
  // this could surface a wrong score. See the spec's §2.
  //
  // BWF only: the diag argument is simply not passed for BAT, so none of the
  // reporting inside matchLiveCourt executes on BAT's path. Runs once per feed
  // update rather than per render, and each distinct line is logged once.
  const liveDiagSeenRef = useRef<Set<string>>(new Set())
  useEffect(() => {
    if (!isBwf || mergedLiveByCourt.size === 0) return
    const seen = liveDiagSeenRef.current
    const once = (key: string, line: string, info: unknown) => {
      if (seen.has(key)) return
      seen.add(key)
      console.debug(line, info)
    }
    const diag: LiveJoinDiag = {
      onEventRejected: (info) => once(
        `rej:${info.matchId}:${info.draw}:${info.event}`,
        '[live-score] court refused: player ids overlap but event differs',
        info,
      ),
      onBlankEvent: (info) => once(
        `blank:${info.matchId}:${info.draw}:${info.event}`,
        '[live-score] event guard off (blank draw or event): joined on player ids alone',
        info,
      ),
    }
    for (const g of matchGroups) {
      for (const m of g.matches) matchLiveCourt(m, mergedLiveByCourt, diag)
    }
  }, [isBwf, mergedLiveByCourt, matchGroups])

  // Periodic background refresh of the viewed day's schedule. The SignalR
  // completion refetch above only fires while a match is on court; when nothing
  // is live (between rounds/sessions) it never triggers, so scores finalized
  // upstream wouldn't appear until a manual reload. This poll fills that gap.
  // It omits fresh=1 so it rides the server's per-day memcache — repeat polls
  // are cheap and don't hammer the upstream (the cache TTL bounds staleness).
  useEffect(() => {
    const url = schedulePollUrl(selectedTournament, selectedDay)
    if (!url) return
    let cancelled = false
    const tick = async () => {
      try {
        const res = await fetch(url)
        const stale = readStaleFlag(res)
        if (!cancelled && stale !== null) setStaleCache(stale)
        const data = await safeJson(res)
        if (!cancelled && !isApiError(data)) {
          const md = data as Pick<MatchesData, 'groups' | 'scheduleUnpublished'>
          setMatchGroups(md.groups)
          setScheduleUnpublished(stale === false && md.scheduleUnpublished === true)
        }
      } catch { /* ignore — next tick retries */ }
    }
    const id = setInterval(tick, 60_000)
    return () => { cancelled = true; clearInterval(id) }
  }, [selectedTournament, selectedDay])


  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return
      const el = document.activeElement as HTMLElement | null
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return
      e.preventDefault()
      playerSearchRef.current?.focus()
      playerSearchRef.current?.select()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'd' && e.key !== 'D') return
      if (e.ctrlKey || e.metaKey || e.altKey) return
      const el = document.activeElement as HTMLElement | null
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return
      e.preventDefault()
      const next = theme === 'dark' ? 'light' : 'dark'
      track('theme_changed', { from: theme, to: next })
      toggleTheme()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [theme, toggleTheme])

  useEffect(() => {
    try {
      const stored = localStorage.getItem('batbracket.highlightResults')
      if (stored === 'true' || stored === 'false') setHighlightResults(stored === 'true')
      // excludeCompleted intentionally does not persist; clear any legacy value
      localStorage.removeItem('batbracket.excludeCompleted')
      // Past events are always shown now; drop the legacy toggle preference.
      localStorage.removeItem('batbracket.showPastTournaments')
    } catch {}
    setCustomTabs(loadCustomTabs())
  }, [])

  useEffect(() => {
    setAlerts(getAlerts())
  }, [])

  // If the active custom tab is deleted out from under us, fall back to Matches.
  useEffect(() => {
    if (viewMode !== 'custom') return
    if (!activeCustomTabId) return
    if (customTabs.some((t) => t.id === activeCustomTabId)) return
    setViewMode('matches')
    setActiveCustomTabId(null)
  }, [viewMode, activeCustomTabId, customTabs])

  useEffect(() => {
    if (viewMode !== 'custom') return
    if (!activeCustomTabId) return
    track('custom_tab_viewed', { tournament_id: selectedTournament, tab_id: activeCustomTabId })
  }, [viewMode, selectedTournament, activeCustomTabId])

  // Upgrade the device-level PostHog person profile with a human-readable name
  // (the first custom tab's nickname) so the persons list shows the nickname
  // instead of the device UUID. Fires on initial load and on any tab mutation.
  useEffect(() => {
    if (customTabs.length === 0) return
    const top = customTabs[0]
    setPersonProps({ name: top.nickname, follows: top.keyword })
  }, [customTabs])

  useEffect(() => {
    document.body.classList.toggle('no-highlight', !highlightResults)
    return () => { document.body.classList.remove('no-highlight') }
  }, [highlightResults])

  useEffect(() => {
    const handleScroll = () => {
      const y = window.scrollY
      if (y <= 10) {
        setHeaderVisible(true)
      } else {
        setHeaderVisible(false)
      }
      lastScrollY.current = y
    }
    window.addEventListener('scroll', handleScroll, { passive: true })
    return () => window.removeEventListener('scroll', handleScroll)
  }, [])

  // Load tournament list on mount
  useEffect(() => {
    fetch('/api/tournaments')
      .then((r) => safeJson(r))
      .then((data) => {
        if (!isApiError(data)) {
          const list = data as TournamentInfo[]
          setTournaments(list)
          setAlerts(recordTournamentSnapshot(list))
        }
      })
      .catch(() => {})
      .finally(() => setLoadingTournaments(false))
  }, [])

  // Poll for new ranking publications (BAT + BWF) on mount. The endpoint is a
  // tiny JSON of per-provider {publishDate, scrapedAt} — no big payload.
  // recordRankingSnapshot seeds each provider's baseline on first sighting, so
  // it alerts only on genuinely new editions.
  useEffect(() => {
    fetch('/api/ranking-meta')
      .then((r) => safeJson(r))
      .then((data) => {
        if (isApiError(data)) return
        const meta = data as Partial<Record<'bat' | 'bwf', { publishDate: string | null }>>
        recordRankingSnapshot('bat', meta.bat?.publishDate ?? null)
        setAlerts(recordRankingSnapshot('bwf', meta.bwf?.publishDate ?? null))
      })
      .catch(() => {})
  }, [])

  // Re-fetch tournament list when the tab becomes visible after >=5min idle.
  // Catches newly-discovered tournaments without periodic polling.
  useEffect(() => {
    let hiddenAt = 0
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAt = Date.now()
        return
      }
      if (document.visibilityState !== 'visible' || hiddenAt === 0) return
      const elapsed = Date.now() - hiddenAt
      hiddenAt = 0
      if (elapsed < 5 * 60 * 1000) return
      fetch('/api/tournaments')
        .then((r) => safeJson(r))
        .then((data) => {
          if (!isApiError(data)) {
            const list = data as TournamentInfo[]
            setTournaments(list)
            setAlerts(recordTournamentSnapshot(list))
          }
        })
        .catch(() => {})
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [])

  // Load draws + matches when tournament changes
  const handleTournamentChange = useCallback(async (id: string, returnDay?: string, initialView?: ViewMode) => {
    // Everything asked for the tournament being left is now out of date: its
    // own load, the day on screen and the open bracket. (The two panels cover
    // the page, so the tournament cannot be changed from under them.)
    const request = ++tournamentRequestRef.current
    const current = () => request === tournamentRequestRef.current
    dayRequestRef.current++
    bracketRequestRef.current++
    // A bracket request left behind no longer ends its own loading state.
    setLoadingBracket(false)
    setSelectedTournament(id)
    setLinkedMatch(null)
    if (typeof window !== 'undefined') {
      if (id) localStorage.setItem('selectedTournament', id)
      else localStorage.removeItem('selectedTournament')
    }
    setSelectedDraw('')
    setDraws([])
    closePath()
    setBracketHtml('')
    setBracketEntrants(undefined)
    setError(null)
    setMatchDays([])
    setMatchGroups([])
    setSelectedDay('')
    setScheduleUnpublished(false)
    setRegulations('')
    setOverviewNotes([])
    setSeedEvents([])
    // Clear cache-source indicators so they don't flash the previous
    // tournament's state during the in-flight switch. The next response
    // will repopulate them from headers.
    setStaleCache(false)
    setDiskCache(false)
    setViewMode(initialView ?? 'matches')
    // A load left behind no longer ends its own loading state (see current()
    // below), so it is ended here — for the case of no tournament at all,
    // which starts no load of its own to end it.
    setLoadingDraws(false)
    setLoadingMatches(false)
    if (!id) return

    setLoadingDraws(true)
    setLoadingMatches(true)
    setPlayerClubMap({})
    const t = tournaments.find((t) => t.id === id)
    setTournamentName(t?.name ?? id)

    // Background: build player→club map from all brackets (non-blocking)
    fetch(`/api/clubs?tournament=${encodeURIComponent(id)}`)
      .then(r => r.json())
      .then((data: Record<string, string>) => { if (current() && data && !('error' in data)) setPlayerClubMap(data) })
      .catch(() => {})

    // Fetch overview (notes + seeds) for BAT tournaments (non-BWF). When the
    // overview route serves a stale-fallback snapshot (BAT was unreachable),
    // it stamps X-Stale-Cache: 1 — surface that on the banner just like the
    // draws/matches paths do.
    const tournamentProvider = t?.provider
    if (tournamentProvider !== 'bwf') {
      fetch(`/api/overview?tournament=${encodeURIComponent(id)}`)
        .then(async r => {
          const stale = readStaleFlag(r)
          if (current() && stale !== null) setStaleCache(stale)
          return r.json() as Promise<TournamentOverview>
        })
        .then((data: TournamentOverview) => {
          if (!current()) return
          if (data?.regulations) setRegulations(data.regulations)
          if (data?.notes) setOverviewNotes(data.notes)
          if (data?.seedEvents) setSeedEvents(data.seedEvents)
        })
        .catch(() => {})
    }

    // safeJson eats the Response object — break apart both fetches so we can
    // inspect X-Stale-Cache before draining the body. Both /api/draws and
    // /api/matches now stamp the header when serving stale, so either one
    // can light up the StaleCacheBanner.
    const [drawsRes, matchesRes] = await Promise.allSettled([
      fetch(`/api/draws?id=${encodeURIComponent(id)}`),
      fetch(`/api/matches?tournament=${encodeURIComponent(id)}`),
    ])

    // The reader opened another tournament while this one was loading. Its
    // answers are dropped whole, and the loading state is left to the load
    // that is still wanted.
    if (!current()) return

    setLoadingDraws(false)
    setLoadingMatches(false)

    if (drawsRes.status === 'fulfilled') {
      const res = drawsRes.value
      const stale = readStaleFlag(res)
      if (stale !== null) setStaleCache(stale)
      const disk = readDiskCacheFlag(res)
      if (disk !== null) setDiskCache(disk)
      const data = await safeJson(res).catch(() => null)
      if (!current()) return
      if (data == null) setError('Failed to load draws')
      else if (isApiError(data)) setError(data.error)
      else setDraws(data as DrawInfo[])
    } else {
      setError('Failed to load draws')
    }

    if (matchesRes.status === 'fulfilled') {
      const res = matchesRes.value
      const stale = readStaleFlag(res)
      if (stale !== null) setStaleCache(stale)
      const disk = readDiskCacheFlag(res)
      if (disk !== null) setDiskCache(disk)
      const matchesData = await safeJson(res).catch(() => null)
      if (!current()) return
      if (matchesData && !isApiError(matchesData)) {
        const md = matchesData as MatchesData
        setMatchDays(md.days)
        const defaultDate = md.currentDate || md.days[0]?.date || ''
        const currentDate = (returnDay && md.days.some(day => day.date === returnDay)) ? returnDay : defaultDate
        const loadingReturnDay = currentDate !== defaultDate
        setMatchGroups(loadingReturnDay ? [] : md.groups)
        setSelectedDay(currentDate)
        if (loadingReturnDay) setLoadingMatches(true)
        const tname = t?.name ?? id
        setAlerts(recordScheduleSnapshot(id, tname, md.days))
        prefetchFutureDayHasMatches(
          id,
          md.days,
          setMatchDays,
          (next) => setAlerts(recordScheduleSnapshot(id, tname, next)),
          setStaleCache,
          current,
        )
        // The full-schedule endpoint skips sibling enrichment for speed. Refetch
        // the current day in the background to populate siblingPlayerIds (used
        // by the next-opponent highlight). No loading flicker.
        if (currentDate) {
          // Wanted only while the reader stays on this day: choosing another
          // (or another tournament) moves dayRequestRef on.
          const dayRequest = dayRequestRef.current
          const dayStillShown = () => dayRequest === dayRequestRef.current
          fetch(`/api/matches?tournament=${encodeURIComponent(id)}&date=${currentDate}`)
            .then(async (res) => {
              const stale = readStaleFlag(res)
              if (dayStillShown() && stale !== null) setStaleCache(stale)
              return { data: await safeJson(res), stale }
            })
            .then(({ data, stale }) => {
              if (dayStillShown() && !isApiError(data)) {
                const md = data as Pick<MatchesData, 'groups' | 'scheduleUnpublished'>
                setMatchGroups(md.groups)
                setScheduleUnpublished(stale === false && md.scheduleUnpublished === true)
              }
            })
            .catch(() => {})
            .finally(() => { if (loadingReturnDay && dayStillShown()) setLoadingMatches(false) })
        }
      }
    }
  }, [tournaments, closePath])

  useEffect(() => {
    if (!selectedTournament) return
    const t = tournaments.find((x) => x.id === selectedTournament)
    track('tournament_opened', {
      tournament_id: selectedTournament,
      tournament_name: t?.name ?? '',
    })
  }, [selectedTournament, tournaments])

  const alertsShownTrackedRef = useRef(false)
  useEffect(() => {
    if (alerts.length === 0 || alertsShownTrackedRef.current) return
    const tournaments = alerts.filter((a) => a.kind === 'tournament').length
    const schedules = alerts.filter((a) => a.kind === 'schedule').length
    track('alert_shown', { count: alerts.length, tournaments, schedules })
    alertsShownTrackedRef.current = true
  }, [alerts])

  useEffect(() => {
    if (!selectedDraw) return
    const d = draws.find((x) => x.drawNum === selectedDraw)
    track('draw_opened', {
      tournament_id: selectedTournament,
      tournament_name: tournamentName,
      draw_id: selectedDraw,
      draw_name: d?.name ?? '',
    })
  }, [selectedDraw, draws, selectedTournament, tournamentName])

  useEffect(() => {
    const q = playerQuery.trim()
    if (q.length < 5 || q === lastSearchTrackedRef.current) return
    const id = setTimeout(() => {
      lastSearchTrackedRef.current = q
      track('player_searched', {
        length: q.length,
        tournament_id: selectedTournament || null,
        draw_id: selectedDraw || null,
      })
    }, 400)
    return () => clearTimeout(id)
  }, [playerQuery, selectedTournament, selectedDraw])

  const fetchBracketFrom = useCallback(async (tournamentId: string, drawNum: string, round: number) => {
    const request = ++bracketRequestRef.current
    const current = () => request === bracketRequestRef.current
    setLoadingBracket(true)
    setError(null)
    const params = new URLSearchParams({ tournament: tournamentId, event: drawNum })
    if (round > 0) params.set('fromRound', String(round))
    try {
      const res = await fetch(`/api/bracket?${params}`)
      const data = await safeJson(res) as BracketData | ApiError
      // The reader has chosen another draw (or tournament) since: this
      // bracket, and any error it ended in, belongs to the one they left.
      if (!current()) return
      // A bracket served from cache because BAT is down raises the banner; a
      // normal answer says nothing about BAT, so it never lowers it.
      if (readStaleFlag(res)) setStaleCache(true)
      if (isApiError(data)) throw new Error(data.error)
      setBracketHtml(data.html)
      setBracketEntrants(data.entrantCount)
    } catch (e: unknown) {
      if (current()) setError(e instanceof Error ? e.message : 'Unknown error')
    } finally {
      // Only the request the reader is waiting on may end the loading state.
      if (current()) setLoadingBracket(false)
    }
  }, [])

  const fetchEventBundle = useCallback(async (tournamentId: string, eventName: string) => {
    // The same counter as fetchBracketFrom: a bundle and a bracket are two
    // answers to the one question of what the bracket view shows.
    const request = ++bracketRequestRef.current
    const current = () => request === bracketRequestRef.current
    setLoadingBracket(true)
    setError(null)
    setEventBundle(null)
    setBracketHtml('')
    setBracketEntrants(undefined)
    try {
      const res = await fetch(`/api/event-bundle?tournament=${encodeURIComponent(tournamentId)}&event=${encodeURIComponent(eventName)}`)
      const data = await safeJson(res) as EventBundle | ApiError
      if (!current()) return
      if (isApiError(data)) throw new Error(data.error)
      setEventBundle(data)
    } catch (e: unknown) {
      if (current()) setError(e instanceof Error ? e.message : 'Unknown error')
    } finally {
      if (current()) setLoadingBracket(false)
    }
  }, [])

  // Load bracket when draw changes
  const handleDrawChange = useCallback(async (drawNum: string) => {
    setSelectedDraw(drawNum)
    setBracketHtml('')
    setBracketEntrants(undefined)
    setEventBundle(null)
    setFromRound(0)
    setFromRoundName('')
    setError(null)
    if (!drawNum || !selectedTournament) {
      // No draw chosen: whatever bracket is still on its way is not wanted.
      bracketRequestRef.current++
      setLoadingBracket(false)
      return
    }
    const d = draws.find((d) => d.drawNum === drawNum)
    setDrawName(d?.name ?? drawNum)
    if (d?.isPlayoff && d.eventName) {
      await fetchEventBundle(selectedTournament, d.eventName)
      return
    }
    await fetchBracketFrom(selectedTournament, drawNum, 0)
  }, [selectedTournament, draws, fetchBracketFrom, fetchEventBundle])

  const handleRoundClick = useCallback(async (roundIndex: number) => {
    if (!selectedTournament || !selectedDraw) return
    const newFrom = roundIndex === fromRound && fromRound > 0 ? 0 : roundIndex
    const label = bracketRef.current?.querySelector(`[data-round-index="${roundIndex}"]`)
    const roundName = label?.textContent ?? ''
    setFromRound(newFrom)
    setFromRoundName(newFrom > 0 ? roundName : '')
    await fetchBracketFrom(selectedTournament, selectedDraw, newFrom)
  }, [selectedTournament, selectedDraw, fromRound, fetchBracketFrom])

  // The open bracket re-reads itself every minute, so a result the server has
  // picked up shows without choosing the draw again. The request is answered
  // from the server's bracket cache (which goes to BAT only when its copy has
  // aged out), and the picture is replaced only when it has actually changed.
  // Quietly: no spinner, and a failed read just waits for the next one.
  const bracketShown = viewMode === 'bracket' && bracketHtml !== '' && !eventBundle
  useEffect(() => {
    if (!bracketShown || !selectedTournament || !selectedDraw) return
    let cancelled = false
    const params = new URLSearchParams({ tournament: selectedTournament, event: selectedDraw })
    if (fromRound > 0) params.set('fromRound', String(fromRound))
    const tick = async () => {
      if (document.visibilityState !== 'visible') return
      try {
        const res = await fetch(`/api/bracket?${params}`)
        if (readStaleFlag(res)) setStaleCache(true)
        const data = await safeJson(res) as BracketData | ApiError
        if (cancelled || isApiError(data) || !data.html) return
        setBracketHtml((shown) => (shown ? data.html : shown))
        setBracketEntrants(data.entrantCount)
      } catch { /* ignore — next tick retries */ }
    }
    const id = setInterval(tick, BRACKET_POLL_MS)
    return () => { cancelled = true; clearInterval(id) }
  }, [bracketShown, selectedTournament, selectedDraw, fromRound])

  // After bracketHtml updates, jump to the pending round if one was requested
  useEffect(() => {
    const jump = pendingJumpRef.current
    if (!jump || !bracketHtml) return
    pendingJumpRef.current = null
    const labels = bracketRef.current?.querySelectorAll<HTMLElement>('.bk-round-label')
    if (!labels) return
    const targetEn = longRoundL(jump.roundName, 'en')
    for (const label of Array.from(labels)) {
      const labelText = label.textContent?.trim() ?? ''
      if (longRoundL(labelText, 'en') === targetEn) {
        const idx = parseInt(label.getAttribute('data-round-index') ?? '-1', 10)
        if (idx > 0) {
          setFromRound(idx)
          setFromRoundName(labelText || jump.roundName)
          fetchBracketFrom(jump.tournamentId, jump.drawNum, idx)
        }
        return
      }
    }
  }, [bracketHtml, fetchBracketFrom])

  const handleOpenBracketAtRound = useCallback(async (drawNum: string, roundName: string) => {
    setViewMode('bracket')
    pendingJumpRef.current = { tournamentId: selectedTournament, drawNum, roundName }
    setSelectedDraw(drawNum)
    const d = draws.find((d) => d.drawNum === drawNum)
    setDrawName(d?.name ?? drawNum)
    setBracketHtml('')
    setBracketEntrants(undefined)
    setEventBundle(null)
    setFromRound(0)
    setFromRoundName('')
    setError(null)
    if (d?.isPlayoff && d.eventName) {
      pendingJumpRef.current = null
      await fetchEventBundle(selectedTournament, d.eventName)
    } else {
      await fetchBracketFrom(selectedTournament, drawNum, 0)
    }
  }, [selectedTournament, draws, fetchBracketFrom, fetchEventBundle])

  const handlePlayerClick = useCallback(async (playerId: string) => {
    if (!selectedTournament) return
    const request = ++playerRequestRef.current
    const current = () => request === playerRequestRef.current
    const cacheKey = `${selectedTournament}:${playerId}`
    const cached = playerCacheRef.current.get(cacheKey)
    if (cached && Date.now() - cached.at < 120_000) {
      setModalProfile(cached.data)
      setModalLoading(false)
      track('player_profile_viewed', {
        player_id: playerId,
        player_name: cached.data.name,
        tournament_id: selectedTournament,
      })
      return
    }
    setModalProfile(null)
    setModalLoading(true)
    try {
      const res = await fetch(`/api/player?tournament=${encodeURIComponent(selectedTournament)}&player=${encodeURIComponent(playerId)}`)
      const data = await safeJson(res) as PlayerProfile | ApiError
      // Another player was clicked, or the panel closed, while this loaded.
      if (!current()) return
      if (!isApiError(data)) {
        playerCacheRef.current.set(cacheKey, { data, at: Date.now() })
        setModalProfile(data)
        track('player_profile_viewed', {
          player_id: playerId,
          player_name: data.name,
          tournament_id: selectedTournament,
        })
      }
    } catch {}
    finally { if (current()) setModalLoading(false) }
  }, [selectedTournament])


  const handleModalClose = useCallback(() => {
    playerRequestRef.current++
    setModalProfile(null)
    setModalLoading(false)
  }, [])

  const handleH2HClick = useCallback(async (h2hUrl: string, m?: MatchEntry) => {
    const t = tournaments.find((x) => x.id === selectedTournament)
    if (m) track('h2h_viewed', {
      tournament_id: selectedTournament,
      tournament_name: t?.name ?? '',
      match_id: h2hUrl,
      team1_names: m.team1.map((p) => p.name),
      team2_names: m.team2.map((p) => p.name),
      team1_ids: m.team1.map((p) => p.playerId).filter(Boolean),
      team2_ids: m.team2.map((p) => p.playerId).filter(Boolean),
      event_id: m.eventId,
      draw: m.draw,
      draw_id: m.drawNum,
      round_name: m.round,
    })
    const request = ++h2hRequestRef.current
    const current = () => request === h2hRequestRef.current
    const cached = h2hCacheRef.current.get(h2hUrl)
    if (cached && Date.now() - cached.at < 120_000) {
      setH2hData(cached.data)
      setH2hLoading(false)
      return
    }
    setH2hData(null)
    setH2hLoading(true)
    try {
      const res = await fetch(`/api/h2h?path=${encodeURIComponent(h2hUrl)}`)
      const data = await safeJson(res) as H2HData | ApiError
      // Another head-to-head was asked for, or the panel closed, meanwhile.
      if (!current()) return
      if (!isApiError(data)) {
        h2hCacheRef.current.set(h2hUrl, { data, at: Date.now() })
        setH2hData(data)
      }
    } catch {}
    finally { if (current()) setH2hLoading(false) }
  }, [selectedTournament, tournaments])

  const handlePathClick = useCallback((drawNum: string, drawName: string) => {
    if (!modalProfile?.playerId) return
    const t = tournaments.find((x) => x.id === selectedTournament)
    openPath(
      { drawNum, drawName, playerId: modalProfile.playerId },
      { tournamentId: selectedTournament, tournamentName: t?.name ?? '' },
    )
  }, [modalProfile, tournaments, selectedTournament, openPath])

  const handleH2HClose = useCallback(() => {
    h2hRequestRef.current++
    setH2hData(null)
    setH2hLoading(false)
  }, [])

  const handleDayChange = useCallback(async (date: string) => {
    if (!selectedTournament) return
    setSelectedDay(date)
    // Any earlier day request is now out of date, including when this switch
    // is to the stats tab and makes no request of its own.
    const request = ++dayRequestRef.current
    if (date === 'stats') return
    setMatchGroups([])
    setScheduleUnpublished(false)
    setLoadingMatches(true)
    try {
      const res = await fetch(`/api/matches?tournament=${encodeURIComponent(selectedTournament)}&date=${date}`)
      const data = await safeJson(res)
      // Days can answer out of order (one may need brackets fetched first).
      // A late answer for a day the reader has left must not replace the
      // matches of the day now selected.
      if (request !== dayRequestRef.current) return
      const stale = readStaleFlag(res)
      if (stale !== null) setStaleCache(stale)
      const disk = readDiskCacheFlag(res)
      if (disk !== null) setDiskCache(disk)
      if (!isApiError(data)) {
        const md = data as Pick<MatchesData, 'groups' | 'scheduleUnpublished'>
        setMatchGroups(md.groups)
        setScheduleUnpublished(stale === false && md.scheduleUnpublished === true)
        setMatchDays(prev => {
          const next = prev.map(d =>
            d.date === date ? { ...d, hasMatches: md.groups.length > 0 } : d
          )
          const tname = tournaments.find((x) => x.id === selectedTournament)?.name ?? selectedTournament
          setAlerts(recordScheduleSnapshot(selectedTournament, tname, next))
          return next
        })
      }
    } catch {}
    // Only the request the reader is waiting on may end the loading state.
    finally { if (request === dayRequestRef.current) setLoadingMatches(false) }
  }, [selectedTournament, tournaments])

  const handleStatsClubFilter = useCallback((club: string) => {
    setPlayerQuery(club)
    setViewMode('matches')
    if (selectedDay === 'stats') {
      const fallbackDay = matchDays.find((d) => d.hasMatches !== false)?.date ?? matchDays[0]?.date ?? ''
      if (fallbackDay) void handleDayChange(fallbackDay)
    }
  }, [selectedDay, matchDays, handleDayChange])

  const returnFromMatchDetail = useCallback(() => {
    if (!readScoreboardEntry(window.history.state)?.detail || pendingBack.current) return
    pendingBack.current = true
    window.history.back()
  }, [])

  const openMatchDetail = useCallback((detail: MatchDetail, match?: MatchEntry) => {
    if (detail.kind === 'player') void handlePlayerClick(detail.playerId)
    else if (detail.kind === 'h2h') void handleH2HClick(detail.path, match)
    else void handleOpenBracketAtRound(detail.drawNum, detail.round)
  }, [handlePlayerClick, handleH2HClick, handleOpenBracketAtRound])

  const handleOpenMatchDetail = useCallback((detail: MatchDetail, anchor: MatchAnchor, match: MatchEntry) => {
    if (!selectedTournament || (viewMode !== 'matches' && viewMode !== 'live' && viewMode !== 'custom')) return
    const origin = {
      ...anchor, tournament: selectedTournament, tournamentName, day: selectedDay, view: viewMode,
      query: playerQuery, excludeCompleted, customTabId: activeCustomTabId,
    }
    const entry = { origin, detail }
    const alreadyInDetail = !!readScoreboardEntry(window.history.state)?.detail
    if (!alreadyInDetail) writeScoreboardEntry({ origin })
    writeScoreboardEntry(entry, !alreadyInDetail)
    setHistoryDetail(entry)
    openMatchDetail(detail, match)
  }, [selectedTournament, tournamentName, selectedDay, viewMode, playerQuery, excludeCompleted, activeCustomTabId, openMatchDetail])

  const restoreScoreboard = useCallback((entry: ScoreboardEntry) => {
    const { origin, detail } = entry
    // Invalidate requests for panels or draws that Back just left.
    handleModalClose()
    handleH2HClose()
    closePath()
    bracketRequestRef.current++
    pendingJumpRef.current = null
    setLoadingBracket(false)
    setError(null)
    if (selectedTournament !== origin.tournament) {
      void handleTournamentChange(origin.tournament, origin.day)
      setTournamentName(origin.tournamentName)
    } else if (selectedDay !== origin.day) {
      void handleDayChange(origin.day)
    }
    setViewMode(origin.view)
    setPlayerQuery(origin.query)
    setExcludeCompleted(origin.excludeCompleted)
    setActiveCustomTabId(origin.customTabId)
    setHistoryDetail(detail ? entry : null)
    setReturnToMatch(prev => ({ entry, revision: (prev?.revision ?? 0) + 1 }))
  }, [selectedTournament, selectedDay, handleTournamentChange, handleDayChange, handleModalClose, handleH2HClose, closePath])

  useEffect(() => {
    const onPopState = (event: PopStateEvent) => {
      pendingBack.current = false
      if (window.location.pathname !== '/') return
      const entry = readScoreboardEntry(event.state)
      if (entry) {
        restoreScoreboard(entry)
        return
      }
      const next = parseUrlState(window.location.search)
      setPlayerQuery(next.q)
      if (next.tournament !== selectedTournament) {
        if (next.view === 'bracket' && next.draw) pendingUrlDrawRef.current = next.draw
        void handleTournamentChange(next.tournament, next.day || undefined, next.view)
      } else {
        setViewMode(next.view)
        if (next.day && next.day !== selectedDay) void handleDayChange(next.day)
        if (next.view === 'bracket' && next.draw && next.draw !== selectedDraw) {
          void handleDrawChange(next.draw)
        }
      }
      setLinkedMatch(next.match ? { tournament: next.tournament, day: next.day, key: next.match } : null)
      if (next.match) setExcludeCompleted(false)
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [restoreScoreboard, selectedTournament, selectedDay, selectedDraw, handleTournamentChange, handleDayChange, handleDrawChange])

  // Pick the initial tournament once the list is known: a `?tournament=` deep
  // link wins (preserving view/day/draw/q), else restore scoreboard Back state,
  // else restore the last selection from localStorage.
  useEffect(() => {
    if (autoSelectedTournamentRef.current) return
    if (loadingTournaments || tournaments.length === 0) return
    autoSelectedTournamentRef.current = true
    if (typeof window === 'undefined') return
    const initial = parseUrlState(window.location.search)
    if (initial.q) setPlayerQuery(initial.q)
    if (initial.tournament) {
      const match = tournaments.find((t) => t.id.toUpperCase() === initial.tournament.toUpperCase())
      if (initial.view === 'bracket' && initial.draw) {
        pendingUrlDrawRef.current = initial.draw
      }
      const id = match?.id ?? initial.tournament.toUpperCase()
      void handleTournamentChange(id, initial.day || undefined, initial.view)
      if (initial.match) {
        setLinkedMatch({ tournament: id, day: initial.day, key: initial.match })
        setExcludeCompleted(false)
      }
      // handleTournamentChange names an unlisted id after itself; the link
      // carries the real name, so use that instead of a bare GUID.
      if (!match && initial.name) setTournamentName(initial.name)
      urlSyncReadyRef.current = true
      return
    }
    const entry = readScoreboardEntry(window.history.state)
    if (entry) {
      restoreScoreboard(entry)
      urlSyncReadyRef.current = true
      return
    }
    const saved = localStorage.getItem('selectedTournament')
    if (saved) {
      const match = tournaments.find((t) => t.id === saved)
      if (match) {
        void handleTournamentChange(saved)
      }
    }
    urlSyncReadyRef.current = true
  }, [loadingTournaments, tournaments, handleTournamentChange, restoreScoreboard])

  // If the initial URL asked for a specific bracket draw, open it once draws load.
  useEffect(() => {
    const wantedDraw = pendingUrlDrawRef.current
    if (!wantedDraw || loadingDraws || draws.length === 0) return
    pendingUrlDrawRef.current = ''
    if (draws.some((d) => d.drawNum === wantedDraw)) {
      void handleDrawChange(wantedDraw)
    }
  }, [draws, loadingDraws, handleDrawChange])

  const linkedMatchKey = linkedMatch?.tournament === selectedTournament && linkedMatch.day === selectedDay
    ? linkedMatch.key : undefined

  // Keep the URL query string in sync with the current tournament, view, day,
  // draw, and search query so any view can be shared or reloaded.
  useEffect(() => {
    if (!urlSyncReadyRef.current || typeof window === 'undefined') return
    if (window.location.pathname !== '/') return
    if (linkedMatch?.tournament === selectedTournament && !selectedDay) return
    const nextSearch = buildUrlSearch({
      tournament: selectedTournament,
      view: viewMode,
      day: selectedDay,
      draw: selectedDraw,
      q: playerQuery,
      match: linkedMatchKey,
    })
    if (nextSearch !== window.location.search) {
      const nextUrl = window.location.pathname + nextSearch + window.location.hash
      window.history.replaceState(window.history.state, '', nextUrl)
    }
  }, [selectedTournament, viewMode, selectedDay, selectedDraw, playerQuery, linkedMatch, linkedMatchKey])

  // Close the Search Help popover on outside click or Escape.
  useEffect(() => {
    if (!searchHelpOpen) return
    const onDown = (e: MouseEvent | TouchEvent) => {
      if (searchHelpRef.current && !searchHelpRef.current.contains(e.target as Node)) {
        setSearchHelpOpen(false)
      }
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSearchHelpOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('touchstart', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('touchstart', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [searchHelpOpen])

  useEffect(() => {
    if (!returnToMatch || restoredRevision.current === returnToMatch.revision) return
    const { entry, revision } = returnToMatch
    if (selectedTournament !== entry.origin.tournament || loadingDraws || loadingMatches) return
    // Wait for the restored schedule to render and for native/router scroll
    // restoration to settle. Anchor to the card, not a stale pixel offset.
    let frame = window.requestAnimationFrame(() => {
      frame = window.requestAnimationFrame(() => {
        restoredRevision.current = revision
        restoreMatchAnchor(document, entry.origin)
        if (entry.detail) openMatchDetail(entry.detail)
      })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [returnToMatch, selectedTournament, loadingDraws, loadingMatches, openMatchDetail])

  const closePlayerDetail = useCallback(() => {
    if (h2hLoading || h2hData || pathTarget) return
    handleModalClose()
    if (historyDetail?.detail?.kind === 'player') returnFromMatchDetail()
  }, [h2hLoading, h2hData, pathTarget, handleModalClose, historyDetail, returnFromMatchDetail])

  const closeH2HDetail = useCallback(() => {
    handleH2HClose()
    if (historyDetail?.detail?.kind === 'h2h') returnFromMatchDetail()
  }, [handleH2HClose, historyDetail, returnFromMatchDetail])

  const scheduleReturnProps = (view: ScheduleView) => ({
    initialUi: returnToMatch?.entry.origin.view === view && returnToMatch.entry.origin.tournament === selectedTournament
      ? returnToMatch.entry.origin.ui : undefined,
    onOpenMatchDetail: handleOpenMatchDetail,
  })

  const handleExport = useCallback(() => {
    if (!bracketRef.current) return
    exportBracketAsJpg({
      bracketEl: bracketRef.current,
      tournamentName,
      eventName: drawName,
    })
  }, [tournamentName, drawName])

  const loading = loadingBracket || loadingDraws

  const customTabStripRef = useRef<HTMLDivElement>(null)
  const openCustomTabEdit = (tabId: string) => {
    setCustomModalMode('edit')
    setCustomModalEditId(tabId)
    setCustomModalOpen(true)
  }
  useLongPress(customTabStripRef, {
    targetSelector: '.custom-tab-button',
    holdMs: 600,
    pressClass: 'custom-tab-button--pressing',
    readyClass: 'custom-tab-button--ready',
    onFire: (el) => {
      const id = el.dataset.customTabId
      if (id) openCustomTabEdit(id)
    },
  })

  usePointerReorder(customTabStripRef, {
    enabled: customTabsEditMode,
    targetSelector: '.custom-tab-button',
    getId: (el) => el.dataset.customTabId ?? null,
    onReorder: (fromId, toId) => {
      if (fromId === toId) return
      const filtered = customTabs.filter((tab) => tab.id !== fromId)
      const insertAt = filtered.findIndex((tab) => tab.id === toId)
      const dragged = customTabs.find((tab) => tab.id === fromId)
      if (!dragged || insertAt < 0) return
      const next = [...filtered.slice(0, insertAt), dragged, ...filtered.slice(insertAt)]
      reorderCustomTabs(next.map((tab) => tab.id))
      setCustomTabs(loadCustomTabs())
    },
  })

  // Past tournaments shown in the dropdown: those started within 30 days of
  // today. Dropdown-only — the full `tournaments` list is left intact so
  // leaderboard stats still aggregate every tournament. Undated done entries
  // stay visible since their start date couldn't be derived.
  const pastCutoffIso = new Date(
    new Date(getTodayIso() + 'T00:00:00Z').getTime() - 30 * 86400000,
  ).toISOString().slice(0, 10)
  // With a player in the search box, every list narrows to their tournaments,
  // and the older ones show without "Show older events…". The tournament
  // that's open always stays.
  const playedBySearched = (tn: TournamentInfo) =>
    !playerTournamentIds || tn.id === selectedTournament || playerTournamentIds.has(tn.id.toUpperCase())
  const recentPastTournaments = tournaments.filter(
    (tn) => tn.done && (!tn.startDateIso || tn.startDateIso >= pastCutoffIso) && playedBySearched(tn),
  )
  const olderPastTournaments = tournaments.filter(
    (tn) => tn.done && !recentPastTournaments.includes(tn) && playedBySearched(tn),
  )
  const olderShown = showOlderPast || !!playerTournamentIds
  // A deep-linked tournament can be older than the 30-day window, or absent
  // from the list entirely. Give it its own option so the dropdown shows what
  // is actually open instead of falling back to the placeholder.
  const selectedOutsideDropdown = !!selectedTournament
    && !tournaments.some((tn) => tn.id === selectedTournament
      && (!tn.done || recentPastTournaments.includes(tn) || (olderShown && olderPastTournaments.includes(tn))))
  const selectedOutsideLabel = (() => {
    const tn = tournaments.find((x) => x.id === selectedTournament)
    return tn ? tournamentLabel(tn, lang) : tournamentName || selectedTournament
  })()

  // Tournaments are admitted once their seeded entries appear, which is days
  // before the draws are made — so "no draws" is a normal, expected state now,
  // not a failure. It has to be distinguished from the in-flight case, hence
  // the loading guard; `error` is handled by its own banner.
  // Every draw of this tournament is a published shape with nobody in it —
  // known before any draw is picked, so the Bracket tab can say so on arrival
  // and the draw dropdown can be disabled rather than offering 33 blank grids.
  const allDrawsUnentered = !loadingDraws && areAllDrawsUnentered(draws)

  // Three roads to the same message: no draws at all, every draw an empty
  // shell, or the one selected turning out to be an empty shell (the fallback
  // for when the server could not tell us up front).
  const noBracketPublished =
    isAwaitingBracketPublication({ selectedTournament, loadingDraws, error, drawCount: draws.length }) ||
    allDrawsUnentered ||
    isDrawWithoutEntries({ bracketHtml, entrantCount: bracketEntrants })

  const switchPrimaryView = (next: 'overview' | 'bracket' | 'matches') => {
    if (next !== viewMode && typeof window !== 'undefined' && window.location.pathname === '/') {
      const nextSearch = buildUrlSearch({
        tournament: selectedTournament,
        view: next,
        day: selectedDay,
        draw: selectedDraw,
        q: playerQuery,
      })
      window.history.pushState(window.history.state, '', window.location.pathname + nextSearch + window.location.hash)
    }
    setViewMode(next)
  }

  const openMyMatch = (match: MyMatch) => {
    const tournament = match.tournament.id
    const day = match.day.date
    const search = buildUrlSearch({ tournament, view: 'matches', day, match: match.key })
    window.history.pushState(window.history.state, '', search)
    writeScoreboardEntry(undefined)
    setReturnToMatch(null)
    setPlayerQuery('')
    setExcludeCompleted(false)
    void handleTournamentChange(tournament, day)
    setLinkedMatch({ tournament, day, key: match.key })
  }

  const showMyMatches = () => {
    window.history.pushState(window.history.state, '', '/')
    writeScoreboardEntry(undefined)
    setPlayerQuery('')
    void handleTournamentChange('')
    window.scrollTo({ top: 0 })
  }

  return (
    <>
      {/* Top bar */}
      <div
        className="sticky top-0 z-50 bg-[var(--surface)] border-b border-[var(--border)] shadow-sm transition-transform duration-300"
        style={{ transform: headerVisible ? 'translateY(0)' : 'translateY(-100%)' }}
      >
        <div className="flex items-center sm:items-end gap-x-2 gap-y-1.5 sm:gap-2.5 px-3 py-1.5 sm:px-4 sm:py-2 flex-wrap">
          <div className="order-1 flex flex-col whitespace-nowrap sm:mr-1">
            {/* The logo carries the wordmark and the "Unofficial Scoreboard"
                tagline as artwork, so it replaces the three appTitle spans —
                but not the subtitle under it, which is the accuracy notice. */}
            {/* A button: tapping the logo reloads the page, the way a site's
                logo usually takes you back to a fresh start. */}
            <button
              type="button"
              className="app-logo"
              aria-label={`${t('appLogoAlt')} — ${t('appLogoRefresh')}`}
              title={t('appLogoRefresh')}
              onClick={() => window.location.reload()}
            />
            <span className={`text-[length:calc(11px*var(--text-scale))] text-[var(--muted)]${selectedTournament ? ' hidden sm:inline' : ''}`}>{t('appSubtitle')}</span>
          </div>

          {/* Tournament selector */}
          <div className="order-3 sm:order-2 flex flex-col gap-1 w-full sm:w-auto">
            <div className="hidden sm:flex items-center justify-between gap-2">
              <label className="text-[length:calc(14px*var(--text-scale))] font-semibold uppercase tracking-wide" style={{ color: 'var(--red)' }}>
                {t('tournament')}
                {playerTournamentIds && (
                  <span className="ml-1.5 normal-case tracking-normal font-normal text-[length:calc(11px*var(--text-scale))] text-[var(--muted)]">
                    · {t('filteredBySearch')}
                  </span>
                )}
              </label>
              {selectedTournamentInfo?.officialUrl && (
                <a
                  href={selectedTournamentInfo.officialUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={t('officialPage')}
                  className="inline-flex items-center gap-0.5 text-[length:calc(10px*var(--text-scale))] font-semibold text-[var(--brand-fg)] hover:underline whitespace-nowrap"
                >
                  {selectedTournamentInfo.provider === 'bwf' ? 'BWF' : 'BAT'} ↗
                </a>
              )}
            </div>
            <div className="flex items-center gap-1.5 w-full sm:w-auto">
              {selectedTournament && followedPlayers.length > 0 && (
                <button
                  type="button"
                  onClick={showMyMatches}
                  className="shrink-0 whitespace-nowrap rounded-md border border-[var(--border)] px-2 py-1.5 text-xs font-semibold text-[var(--brand-fg)] hover:border-[var(--brand)]"
                >
                  {t('myMatches')}
                </button>
              )}
              <select
                ref={tournamentSelectRef}
                aria-label={t('tournament')}
                value={selectedTournament}
                onChange={(e) => {
                  if (e.target.value === SHOW_OLDER_VALUE) {
                    // Not a tournament: reveal the older group and reopen the
                    // picker on it. The controlled value snaps back to the
                    // current selection on re-render.
                    setShowOlderPast(true)
                    requestAnimationFrame(() => {
                      try { tournamentSelectRef.current?.showPicker() } catch {}
                    })
                    return
                  }
                  if (e.target.value !== selectedTournament && typeof window !== 'undefined' && window.location.pathname === '/') {
                    const nextSearch = buildUrlSearch({ tournament: e.target.value, view: 'matches', q: playerQuery })
                    window.history.pushState(window.history.state, '', window.location.pathname + nextSearch + window.location.hash)
                  }
                  handleTournamentChange(e.target.value)
                }}
                disabled={loadingTournaments}
                className="flex-1 min-w-0 sm:flex-none border border-[var(--border)] rounded-md px-2.5 py-1.5 text-xs sm:min-w-[160px] sm:max-w-[260px] lg:max-w-[340px] truncate bg-[var(--surface)] text-[var(--fg)] focus:outline-none focus:border-[var(--brand)] disabled:opacity-50"
              >
                <option value="">
                  {loadingTournaments ? t('loading') : t('selectTournament')}
                </option>
                {tournaments.filter((tn) => !tn.done && playedBySearched(tn)).map((tn) => (
                  <option key={tn.id} value={tn.id}>{tournamentLabel(tn, lang)}</option>
                ))}
                {recentPastTournaments.length > 0 && (
                  <optgroup label={t('pastEvents')}>
                    {recentPastTournaments.map((tn) => (
                      <option key={tn.id} value={tn.id}>{tournamentLabel(tn, lang)}</option>
                    ))}
                  </optgroup>
                )}
                {olderShown && olderPastTournaments.length > 0 && (
                  // One group per year and provider (BAT 2026, BWF 2026, BAT 2025…)
                  // so a long history stays scannable.
                  groupOlderEvents(olderPastTournaments).map((g) => (
                    <optgroup key={g.label} label={g.label}>
                      {g.items.map((tn) => (
                        <option key={tn.id} value={tn.id}>{tournamentLabel(tn, lang)}</option>
                      ))}
                    </optgroup>
                  ))
                )}
                {!olderShown && olderPastTournaments.length > 0 && (
                  <option value={SHOW_OLDER_VALUE}>{t('showOlderEvents')}</option>
                )}
                {selectedOutsideDropdown && (
                  <optgroup label={t('pastEvents')}>
                    <option value={selectedTournament}>{selectedOutsideLabel}</option>
                  </optgroup>
                )}
              </select>
              {selectedTournamentInfo?.officialUrl && (
                <a
                  href={selectedTournamentInfo.officialUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={t('officialPage')}
                  className="sm:hidden shrink-0 inline-flex items-center px-2 py-1.5 rounded-md border border-[var(--border)] bg-[var(--bg)] text-[length:calc(10px*var(--text-scale))] font-semibold text-[var(--brand-fg)] whitespace-nowrap"
                >
                  {selectedTournamentInfo.provider === 'bwf' ? 'BWF' : 'BAT'} ↗
                </a>
              )}
            </div>
          </div>

          {/* Draw selector — only relevant in bracket view */}
          {viewMode === 'bracket' && (
            <div className="order-5 sm:order-3 flex flex-col gap-1 w-full sm:w-auto">
              <label className={`hidden sm:block ${lang === 'th' ? 'text-[length:calc(12px*var(--text-scale))]' : 'text-[length:calc(10px*var(--text-scale))]'} font-semibold text-[var(--muted)] uppercase tracking-wide`}>
                {t('draw')}
              </label>
              <select
                aria-label={t('draw')}
                value={selectedDraw}
                onChange={(e) => handleDrawChange(e.target.value)}
                disabled={!selectedTournament || loadingDraws || draws.length === 0 || allDrawsUnentered}
                className="border border-[var(--border)] rounded-md px-2.5 py-1.5 text-xs w-full sm:w-auto sm:min-w-[160px] bg-[var(--surface)] text-[var(--fg)] focus:outline-none focus:border-[var(--brand)] disabled:opacity-50"
              >
                <option value="">
                  {loadingDraws
                    ? t('loading')
                    : selectedTournament && (draws.length === 0 || allDrawsUnentered)
                    ? t('noDraws')
                    : t('selectDraw')}
                </option>
                {draws.map((d) => (
                  <option key={d.drawNum} value={d.drawNum}>
                    {d.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Player search. Always shown: besides the match list it also narrows
              the tournament dropdown to the searched players' tournaments. */}
          <div className="order-4 sm:order-3 flex flex-col gap-1 w-full sm:w-auto">
            <div className="hidden sm:flex items-center gap-1.5">
              <label className={`${lang === 'th' ? 'text-[length:calc(12px*var(--text-scale))]' : 'text-[length:calc(10px*var(--text-scale))]'} font-semibold text-[var(--muted)] uppercase tracking-wide`}>
                {t('trackLabel')}
              </label>
            </div>
            <div className="flex items-center gap-1.5 w-full sm:w-auto">
              <PlayerSearchBox
                ref={playerSearchRef}
                value={playerQuery}
                onChange={setPlayerQuery}
                candidates={selectedTournament ? searchCandidates : indexNameSuggestions}
                playerSelected={viewMode === 'matches' && !!exactPlayer}
              />
              <span ref={searchHelpRef} className="relative inline-block shrink-0">
                <button
                  type="button"
                  onClick={() => setSearchHelpOpen((o) => !o)}
                  aria-label={t('searchHelpLabel')}
                  aria-expanded={searchHelpOpen}
                  aria-haspopup="true"
                  className="inline-flex items-center justify-center w-6 h-6 sm:w-5 sm:h-5 rounded-full border border-[var(--border)] bg-[var(--surface)] text-[length:calc(11px*var(--text-scale))] font-bold text-[var(--muted)] leading-none hover:bg-[var(--border)] hover:text-[var(--fg)] cursor-pointer"
                >?</button>
                {searchHelpOpen && (
                  <div
                    role="dialog"
                    aria-label={t('searchHelpLabel')}
                    className="absolute right-0 sm:left-0 sm:right-auto top-full mt-1.5 z-[70] w-[min(320px,calc(100vw-24px))] p-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] text-[var(--fg)] text-xs leading-relaxed shadow-xl normal-case tracking-normal font-normal space-y-2.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <p className="m-0">{t('searchHelp')}</p>
                      <button
                        type="button"
                        onClick={() => setSearchHelpOpen(false)}
                        aria-label={t('close')}
                        className="shrink-0 text-[var(--muted)] hover:text-[var(--fg)] leading-none p-0.5"
                      >✕</button>
                    </div>
                    <div className="space-y-1">
                      <div className="text-[10px] font-semibold uppercase tracking-wide text-[var(--muted)]">
                        {t('searchHelpTryExamples')}
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {['MS U17', 'U15 & SF', 'BS | GS'].map((example) => (
                          <button
                            key={example}
                            type="button"
                            onClick={() => {
                              setPlayerQuery(example)
                              setSearchHelpOpen(false)
                              playerSearchRef.current?.focus()
                            }}
                            className="px-2 py-0.5 rounded border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--brand)] text-[11px] font-mono text-[var(--fg)]"
                          >
                            {example}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
              </span>
            </div>
          </div>

          {/* Right-side controls: sits beside the logo on mobile Row 1,
              and on the right on desktop. */}
          <div className="order-2 sm:order-4 ml-auto flex items-center justify-end gap-1 sm:gap-1.5">
            <OnlinePill />
            <DiskCacheBadge visible={diskCache} />
            {viewMode === 'bracket' && (
              <>
                <ShareViewButton title={tournamentName} compactOnMobile />
                <button
                  onClick={handleExport}
                  disabled={!bracketHtml || loading || noBracketPublished}
                  className="bg-green-600 hover:bg-green-700 disabled:opacity-40 text-white rounded-md px-2.5 sm:px-3 py-1.5 text-xs font-semibold whitespace-nowrap transition-colors"
                >
                  {t('exportJpg')}
                </button>
              </>
            )}
            <Link
              href="/schedule"
              title={t('schTitle')}
              aria-label={t('schTitle')}
              className="inline-flex items-center justify-center w-[28px] sm:w-[30px] h-[28px] rounded-md border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--bg)] text-[var(--fg)] text-sm"
            >📅</Link>
            <Link
              href="/leaderboards"
              title={t('leaderboards')}
              aria-label={t('leaderboards')}
              className="inline-flex items-center justify-center w-[28px] sm:w-[30px] h-[28px] rounded-md border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--bg)] text-[var(--fg)] text-sm"
            >🏆</Link>
            <AlertBell
              alerts={alerts}
              onDismiss={() => setAlerts(dismissAlerts())}
              hasFollowing={pushFollows.status === 'ok' || pushFollows.status === 'local'}
              following={<><SiteNewsSwitch /><FollowingList tournamentNames={tournamentNames} /></>}
            />
            <DisplaySettingsMenu />
          </div>
        </div>
      </div>

      <StaleCacheBanner visible={staleCache} />

      {/* View mode tabs */}
      {selectedTournament && (
        <div ref={customTabStripRef} className="flex items-center justify-evenly sm:justify-start gap-0 px-[3px] py-0 bg-[var(--surface)] border-b border-[var(--border)]">
          {(regulations || overviewNotes.length > 0 || seedEvents.length > 0) && (
            <button
              onClick={() => switchPrimaryView('overview')}
              className={`px-[5px] sm:px-4 py-2.5 text-xs font-semibold border-b-2 transition-colors ${
                viewMode === 'overview'
                  ? 'border-[var(--brand)] text-[var(--brand-fg)]'
                  : 'border-transparent text-[var(--muted)] hover:text-[var(--fg)]'
              }`}
            >
              {t('overview')}
            </button>
          )}
          <button
            onClick={() => switchPrimaryView('bracket')}
            className={`px-[5px] sm:px-4 py-2.5 text-xs font-semibold border-b-2 transition-colors ${
              viewMode === 'bracket'
                ? 'border-[var(--brand)] text-[var(--brand-fg)]'
                : 'border-transparent text-[var(--muted)] hover:text-[var(--fg)]'
            }`}
          >
            {t('bracket')}
          </button>
          <button
            onClick={() => historyDetail?.detail?.kind === 'bracket' && viewMode === 'bracket'
              ? returnFromMatchDetail() : switchPrimaryView('matches')}
            className={`px-[5px] sm:px-4 py-2.5 text-xs font-semibold border-b-2 transition-colors ${
              viewMode === 'matches'
                ? 'border-[var(--brand)] text-[var(--brand-fg)]'
                : 'border-transparent text-[var(--muted)] hover:text-[var(--fg)]'
            }`}
          >
            {t('matchSchedule')}
            {loadingMatches && <span className="ml-1 opacity-50">…</span>}
          </button>
          {hasLiveData && (
            <button
              onClick={() => setViewMode('live')}
              aria-label={`${t('liveMatches')} (${liveMatchCount})`}
              title={`${t('liveMatches')} (${liveMatchCount})`}
              className={`px-[5px] sm:px-4 py-2.5 text-xs font-semibold border-b-2 transition-colors inline-flex items-center gap-1 whitespace-nowrap ${
                viewMode === 'live'
                  ? 'border-[var(--brand)] text-[var(--brand-fg)]'
                  : 'border-transparent text-[var(--muted)] hover:text-[var(--fg)]'
              }`}
            >
              <span className="ms-live-badge !mr-0">{t('live')}</span>
              <span className="opacity-70 tabular-nums">{liveMatchCount}</span>
            </button>
          )}
          {customTabs.length > 0 && (
            <div className="mx-1.5 h-4 w-px bg-[var(--border)] shrink-0" aria-hidden="true" />
          )}
          {customTabs.map((tab) => (
            <CustomTabButton
              key={tab.id}
              tab={tab}
              active={viewMode === 'custom' && activeCustomTabId === tab.id}
              editMode={customTabsEditMode}
              onActivate={() => {
                setViewMode('custom')
                setActiveCustomTabId(tab.id)
              }}
              onEdit={() => openCustomTabEdit(tab.id)}
            />
          ))}
          {customTabs.length < MAX_CUSTOM_TABS && (
            <button
              onClick={() => {
                setCustomModalMode('create')
                setCustomModalEditId(null)
                setCustomModalOpen(true)
              }}
              aria-label={t('customTabAddTooltip')}
              title={t('customTabAddTooltip')}
              className="px-[5px] sm:px-3 py-2.5 text-xs font-semibold border-b-2 border-transparent text-[var(--muted)] hover:text-[var(--fg)] transition-colors"
            >+</button>
          )}
          {customTabs.length > 0 && (
            <button
              onClick={() => setCustomTabsEditMode((v) => !v)}
              aria-label={customTabsEditMode ? t('customTabEditDone') : t('customTabEditTabs')}
              title={customTabsEditMode ? t('customTabEditDone') : t('customTabEditTabs')}
              className={`px-[5px] sm:px-3 py-2.5 text-xs font-semibold border-b-2 transition-colors ${
                customTabsEditMode
                  ? 'border-[var(--brand)] text-[var(--brand-fg)]'
                  : 'border-transparent text-[var(--muted)] hover:text-[var(--fg)]'
              }`}
            >{customTabsEditMode ? '✓' : '✎'}</button>
          )}
        </div>
      )}

      {/* Hint banner (bracket view only) */}
      {viewMode === 'bracket' && !noBracketPublished && (
        <div className="px-5 py-1.5 bg-[var(--info-bg)] border-b border-[var(--border)] text-xs text-[var(--info-fg)]">
          {t('bracketRoundHint')}
        </div>
      )}

      {/* Legend (bracket view only) */}
      {viewMode === 'bracket' && !noBracketPublished && (
        <div className="flex gap-4 px-5 py-2 bg-[var(--surface)] border-b border-[var(--row-sep)] text-xs text-[var(--muted)]">
          <div className="flex items-center gap-1.5">
            <div className="w-3 h-3 rounded-sm bg-green-100 border border-green-300" />
            {t('winner')}
          </div>
          <div className="flex items-center gap-1.5">
            <div className="w-3 h-3 rounded-sm bg-gray-50 border border-gray-300" />
            {t('notPlayed')}
          </div>
          <div className="flex items-center gap-1.5">
            <div className="w-3 h-3 rounded-sm bg-yellow-100 border border-yellow-400" />
            {t('trackedPlayer')}
          </div>
        </div>
      )}

      {/* Error */}
      {error && (
        <div className="m-6 p-4 bg-red-50 border border-red-200 rounded-lg text-red-700 text-sm">
          {error}
        </div>
      )}

      {/* Overview view */}
      {viewMode === 'overview' && (
        <div className="px-5 py-5 max-w-4xl space-y-6">

          {/* Regulations */}
          {regulations && (
            <section>
              <h2 className="text-sm font-semibold uppercase tracking-wide text-[var(--muted)] mb-3">
                {t('regulations')}
              </h2>
              <div
                className="p-4 rounded-lg border border-[var(--border)] bg-[var(--surface)] text-[var(--fg)] text-sm leading-relaxed"
                dangerouslySetInnerHTML={{ __html: regulations }}
              />
            </section>
          )}

          {/* Tournament Information */}
          {overviewNotes.length > 0 && (
            <section>
              <h2 className="text-sm font-semibold uppercase tracking-wide text-[var(--muted)] mb-3">
                {t('tournamentInformation')}
              </h2>
              {overviewNotes.map((html, i) => (
                <div
                  key={i}
                  className="mb-3 p-4 rounded-lg border border-[var(--border)] bg-[var(--surface)] text-[var(--fg)] text-sm leading-relaxed"
                  dangerouslySetInnerHTML={{ __html: html }}
                />
              ))}
            </section>
          )}

          {/* Seeded Entries */}
          {seedEvents.length > 0 && (
            <section>
              <h2 className="text-sm font-semibold uppercase tracking-wide text-[var(--muted)] mb-3">
                {t('seededEntries')}
              </h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {seedEvents.map((ev, i) => (
                  <div key={i} className="rounded-lg border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
                    <div className="px-3 py-2 border-b border-[var(--border)] bg-[var(--bg)]">
                      <span className="text-xs font-semibold text-[var(--fg)]">{ev.eventName}</span>
                    </div>
                    <div className="divide-y divide-[var(--row-sep)]">
                      {ev.seeds.map((entry) => (
                        <div key={entry.seed} className="flex items-baseline gap-2.5 px-3 py-1.5">
                          <span className="text-xs font-semibold text-[var(--muted)] w-4 shrink-0 text-right">{entry.seed}</span>
                          <span className="text-xs text-[var(--fg)]">{entry.players.join(' / ')}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

        </div>
      )}

      {/* Bracket view */}
      {viewMode === 'bracket' && (
        <>
          {historyDetail?.detail?.kind === 'bracket' && (
            <button type="button" onClick={returnFromMatchDetail}
              className="mx-3 mt-2 min-h-[44px] px-2 text-sm font-semibold text-[var(--brand-fg)]">
              <span aria-hidden="true">← </span>{t('backToMatch')}
            </button>
          )}
          {!bracketHtml && !eventBundle && !loading && !error && (
            <div className="p-10 text-center text-[var(--muted)] text-sm">
              {!selectedTournament
                ? t('startPrompt')
                : noBracketPublished
                ? t('noBracketPublished')
                : !selectedDraw
                ? t('selectDrawPrompt')
                : t('loading')}
            </div>
          )}

          {loadingBracket && (
            <div className="p-10 text-center text-[var(--muted)] text-sm">
              <span className="inline-block w-3.5 h-3.5 border-2 border-current border-t-transparent rounded-full animate-spin mr-2 align-[-2px]" />
              {t('loadingBracket')}
            </div>
          )}

          {fromRound > 0 && bracketHtml && (
            <div className="flex items-center gap-2 px-5 py-1.5 bg-[var(--info-bg)] border-b border-[var(--border)] text-xs text-[var(--info-fg)]">
              <span>{t('viewingFrom')} <strong>{fromRoundName}</strong></span>
              <button
                onClick={() => handleRoundClick(0)}
                className="ml-1 underline hover:no-underline"
              >
                {t('showAllRounds')}
              </button>
            </div>
          )}

          {eventBundle && !loadingBracket && (
            <EventBundleView
              bundle={eventBundle}
              playerQuery={playerQuery}
              playerClubMap={playerClubMap}
              tournamentId={selectedTournament}
              onPlayerClick={handlePlayerClick}
              onRoundClick={handleRoundClick}
              bracketRef={bracketRef}
            />
          )}
          {!eventBundle && bracketHtml && !loadingBracket && noBracketPublished && (
            <div className="p-10 text-center text-[var(--muted)] text-sm">
              {t('noBracketPublished')}
            </div>
          )}
          {!eventBundle && bracketHtml && !loadingBracket && !noBracketPublished && (
            <BracketCanvas
              bracketHtml={bracketHtml}
              playerQuery={playerQuery}
              bracketRef={bracketRef}
              onRoundClick={handleRoundClick}
              onPlayerClick={handlePlayerClick}
              playerClubMap={playerClubMap}
            />
          )}
        </>
      )}

      {/* Landing view when no tournament is selected */}
      {!selectedTournament && (
        <TournamentLanding
          tournaments={tournaments.filter((tn) => !tn.done && playedBySearched(tn))}
          recentPast={recentPastTournaments}
          loading={loadingTournaments}
          myMatches={followedPlayers.length > 0 && !loadingTournaments
            ? <MyMatches tournaments={tournaments} follows={followedPlayers} onOpenMatch={openMyMatch} />
            : null}
          hasOlder={olderPastTournaments.length > 0}
          filteredBySearch={!!playerTournamentIds}
          onSelectTournament={(id) => {
            if (typeof window !== 'undefined' && window.location.pathname === '/') {
              const nextSearch = buildUrlSearch({ tournament: id, view: 'matches', q: playerQuery })
              window.history.pushState(window.history.state, '', window.location.pathname + nextSearch + window.location.hash)
            }
            void handleTournamentChange(id)
          }}
          onBrowseOlder={() => {
            setShowOlderPast(true)
            requestAnimationFrame(() => {
              tournamentSelectRef.current?.focus()
              try { tournamentSelectRef.current?.showPicker?.() } catch {}
            })
          }}
        />
      )}

      {/* Matches view */}
      {selectedTournament && viewMode === 'matches' && (
        <MatchSchedule
          key={returnToMatch?.revision ?? 0}
          {...scheduleReturnProps('matches')}
          linkedMatchKey={linkedMatchKey}
          groups={matchGroups}
          days={matchDays}
          selectedDay={selectedDay}
          onDayChange={handleDayChange}
          loading={loadingMatches}
          playerQuery={playerQuery}
          excludeCompleted={excludeCompleted}
          onExcludeCompletedChange={setExcludeCompleted}
          highlightResults={highlightResults}
          onHighlightResultsChange={(next) => {
            setHighlightResults(next)
            try { localStorage.setItem('batbracket.highlightResults', String(next)) } catch {}
          }}
          eventToPlayoffDrawNum={eventToPlayoffDrawNum}
          playerClubMap={playerClubMap}
          liveCourts={liveCourts}
          heldFinals={liveView.finals}
          tournamentId={selectedTournament}
          tournamentName={tournamentName}
          playerSchedule={nextPlayerSchedule}
          showCourtsideBar={!headerVisible && !!exactPlayer}
          scheduleUnpublished={scheduleUnpublished}
          playerScheduleStatus={playerDays.key === playerDaysKey ? playerDays.status : 'loading'}
          onChooseTournament={() => {
            tournamentSelectRef.current?.focus()
            try { tournamentSelectRef.current?.showPicker?.() } catch { /* focus is the fallback */ }
          }}
          onShowFinished={() => setExcludeCompleted(false)}
          onPlayerClick={handlePlayerClick}
          onClubFilter={handleStatsClubFilter}
        />
      )}

      {/* Custom view */}
      {viewMode === 'custom' && activeCustomTabId && (() => {
        const active = customTabs.find((t) => t.id === activeCustomTabId)
        if (!active) return null
        return (
          <MatchSchedule
            key={returnToMatch?.revision ?? 0}
            {...scheduleReturnProps('custom')}
            groups={matchGroups}
            days={matchDays}
            selectedDay={selectedDay}
            onDayChange={handleDayChange}
            loading={loadingMatches}
            playerQuery={active.keyword}
            teamLabel={active.nickname}
            excludeCompleted={false}
            highlightMatches={false}
            playerClubMap={playerClubMap}
            liveCourts={liveCourts}
            heldFinals={liveView.finals}
            tournamentId={selectedTournament}
            tournamentName={tournamentName}
          />
        )
      })()}

      {/* Live matches view */}
      {viewMode === 'live' && (
        <MatchSchedule
          key={returnToMatch?.revision ?? 0}
          {...scheduleReturnProps('live')}
          groups={liveGroups}
          days={[]}
          selectedDay={selectedDay}
          onDayChange={handleDayChange}
          loading={loadingMatches}
          playerQuery={playerQuery}
          excludeCompleted={excludeCompleted}
          onExcludeCompletedChange={setExcludeCompleted}
          highlightResults={highlightResults}
          onHighlightResultsChange={(next) => {
            setHighlightResults(next)
            try { localStorage.setItem('batbracket.highlightResults', String(next)) } catch {}
          }}
          showJumpToNext={false}
          playerClubMap={playerClubMap}
          liveCourts={liveCourts}
          heldFinals={liveView.finals}
          tournamentId={selectedTournament}
          tournamentName={tournamentName}
        />
      )}

      {/* Player profile modal */}
      {(modalLoading || modalProfile) && (
        <PlayerModal
          profile={modalProfile}
          loading={modalLoading}
          onClose={closePlayerDetail}
          replaceOnFullProfile={historyDetail !== null}
          onH2HClick={handleH2HClick}
          onPlayerClick={handlePlayerClick}
          provider={tournaments.find((x) => x.id === selectedTournament)?.provider}
          draws={draws}
          onPathClick={handlePathClick}
          tournamentId={selectedTournament || undefined}
        />
      )}

      {/* Path to the final */}
      {pathTarget && selectedTournament && (
        <PathToFinalModal
          tournamentId={selectedTournament}
          drawNum={pathTarget.drawNum}
          drawName={pathTarget.drawName}
          playerId={pathTarget.playerId}
          onClose={closePath}
          onPlayerClick={(id) => { closePath(); handlePlayerClick(id) }}
        />
      )}

      {/* H2H modal */}
      {(h2hLoading || h2hData) && (
        <H2HModal
          data={h2hData}
          loading={h2hLoading}
          onClose={closeH2HDetail}
        />
      )}

      <CustomTabModal
        open={customModalOpen}
        mode={customModalMode}
        initial={
          customModalMode === 'edit' && customModalEditId
            ? customTabs.find((t) => t.id === customModalEditId) ?? null
            : null
        }
        onClose={() => setCustomModalOpen(false)}
        onSave={(input) => {
          if (customModalMode === 'create') {
            const created = addCustomTab(input)
            if (created) {
              const next = loadCustomTabs()
              setCustomTabs(next)
              setActiveCustomTabId(created.id)
              setViewMode('custom')
              track('custom_tab_created', {
                count: next.length,
                keyword_len: input.keyword.length,
                has_and: input.keyword.includes('&'),
                has_or: input.keyword.includes('|'),
              })
            }
          } else if (customModalEditId) {
            updateCustomTab(customModalEditId, input)
            setCustomTabs(loadCustomTabs())
            track('custom_tab_edited', {
              keyword_len: input.keyword.length,
              has_and: input.keyword.includes('&'),
              has_or: input.keyword.includes('|'),
            })
          }
          setCustomModalOpen(false)
        }}
        onDelete={
          customModalMode === 'edit' && customModalEditId
            ? () => {
                const idToDelete = customModalEditId
                deleteCustomTab(idToDelete)
                const remaining = loadCustomTabs()
                setCustomTabs(remaining)
                if (activeCustomTabId === idToDelete) {
                  setActiveCustomTabId(null)
                  setViewMode('matches')
                }
                setCustomModalOpen(false)
                track('custom_tab_deleted', { remaining: remaining.length })
              }
            : undefined
        }
      />


      <ScrollToTopButton />
    </>
  )
}
