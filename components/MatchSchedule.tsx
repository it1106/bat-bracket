'use client'

import { useId, useMemo, useRef, useState, useEffect } from 'react'
import type { MatchScheduleGroup, MatchDay, MatchEntry, MatchPlayer } from '@/lib/types'
import { matchLiveCourt, mergeLiveView, type CourtLive } from '@/lib/live-score'
import { useLanguage } from '@/lib/LanguageContext'
import { useFirstUnplayed } from '@/lib/useFirstUnplayed'
import { computePlayingOrder } from '@/lib/playingOrder'
import { ALL_VENUES, collectVenues, filterGroupsByVenue } from '@/lib/venues'
import { expandSearchQuery, parseSearchQuery, useSearchAliasesVersion } from '@/lib/searchAliases'
import { abbrevRoundL, longRoundL } from '@/lib/i18n'
import { queryMatchesCountry } from '@/lib/countryCodes'
import { track } from '@/lib/analytics'
import { buildNextOppMap } from '@/lib/nextOpp'
import { useLongPress } from '@/lib/useLongPress'
import { fetchBatYobs, loadStoredYobs } from '@/lib/yobClient'
import { BAT_YOB_LOOKUP_ENABLED } from '@/lib/bat-yob-switch'
import TeamScheduleButton from '@/components/TeamScheduleButton'
import { buildTeamSchedule } from '@/lib/teamSchedule'
import { buildFilename, captureMatchImageFile, prewarmFontEmbedCSS, shareFile } from '@/lib/shareMatchAsImage'
import JumpToNextButton from '@/components/JumpToNextButton'
import TournamentStatsPanel from '@/components/TournamentStatsPanel'
import ShareViewButton from '@/components/ShareViewButton'
import { collectScheduleCategories, collectScheduleDisciplines, matchInCategory, matchInDiscipline } from '@/lib/scheduleCategories'
import { fetchBwfAges } from '@/lib/bwfAgesClient'
import { scheduleMatchKey, type PlayerSchedule, type PlayerScheduleMatch } from '@/lib/playerSchedule'
import { courtIsTba, upcomingCourt } from '@/lib/upcoming-match'
import { splitAssignedCourt } from '@/lib/courtDisplay'
import { getTodayIso } from '@/lib/today'
import type { MatchAnchor, MatchDetail, ScheduleUi } from '@/lib/scoreboardHistory'

interface Props {
  groups: MatchScheduleGroup[]
  days: MatchDay[]
  selectedDay: string
  onDayChange: (date: string) => void
  loading: boolean
  initialUi?: ScheduleUi
  linkedMatchKey?: string
  onOpenMatchDetail?: (detail: MatchDetail, anchor: MatchAnchor, match: MatchEntry) => void
  playerQuery: string
  excludeCompleted?: boolean
  onExcludeCompletedChange?: (next: boolean) => void
  highlightResults?: boolean
  onHighlightResultsChange?: (next: boolean) => void
  highlightMatches?: boolean
  showJumpToNext?: boolean
  onEventClick?: (drawNum: string, round: string) => void
  eventToPlayoffDrawNum?: Record<string, string>
  playerClubMap?: Record<string, string>
  onPlayerClick?: (playerId: string) => void
  onH2HClick?: (h2hUrl: string, m: MatchEntry) => void
  /** Courts in play now. Drives playing order, so it must exclude held finals. */
  liveCourts?: Map<string, CourtLive>
  /**
   * Completed scorelines held after their court was recycled, keyed by matchId
   * (BWF only — see the spec's §3). Merged in for rendering a result, but
   * deliberately kept out of playing order: a held final is finished, not on
   * court.
   */
  heldFinals?: Map<number, CourtLive>
  tournamentId?: string
  tournamentName?: string
  /** Who the current search stands for, for the schedule picture: a custom
   *  tab's name. Defaults to the search text. */
  teamLabel?: string
  playerSchedule?: PlayerSchedule
  scheduleUnpublished?: boolean
  showCourtsideBar?: boolean
  playerScheduleStatus?: 'loading' | 'ready' | 'partial'
  onChooseTournament?: () => void
  onShowFinished?: () => void
  onClubFilter?: (club: string) => void
}

// Extracts the completed sets and the in-progress set from a live record.
// Some tournament feeds put the in-progress set into `setScores` with
// winner=0 instead of surfacing it via `current`; this helper unifies
// both shapes so the in-progress score gets the .set-live cell + flash.
function liveProgress(live: CourtLive | null): {
  completedSets: { t1: number; t2: number }[]
  currentT1: number | null
  currentT2: number | null
} {
  if (!live) return { completedSets: [], currentT1: null, currentT2: null }
  const completedSets = live.setScores.filter((s) => s.winner !== 0)
  const inProgress = live.setScores.find((s) => s.winner === 0)
  const currentT1 = live.current?.t1 ?? inProgress?.t1 ?? null
  const currentT2 = live.current?.t2 ?? inProgress?.t2 ?? null
  return { completedSets, currentT1, currentT2 }
}

// A single AND-group is satisfied by one side iff the draw name matches the
// group OR a player on that side matches it. Shared by the search filter
// (both sides combined) and the win/loss breakdown (one side at a time) so the
// two can never drift apart.
function sideMatchesGroup(
  team: MatchPlayer[],
  entry: MatchEntry,
  group: string[],
  clubMap?: Record<string, string>,
): boolean {
  if (group.some((q) => entry.draw.toLowerCase().includes(q))) return true
  if (roundMatchesQuery(entry.round, group)) return true
  return team.some((p) => playerMatchesQuery(p, group, clubMap))
}

// Lets the user filter by round phase using the English short/long forms —
// "QF", "SF", "R16", "F", or "quarter"/"semi"/"final"/"round of 16" — always
// in English regardless of the UI language, since that's what people type.
// The stored round is raw site text (schedule) or the normalized long form
// (bracket), so we match against the raw string, its English abbreviation, and
// its English long name to be format-independent.
function roundMatchesQuery(round: string, group: string[]): boolean {
  const raw = round.trim().toLowerCase()
  if (!raw) return false
  const abbr = abbrevRoundL(round, 'en').toLowerCase()
  const long = longRoundL(round, 'en').toLowerCase()
  return group.some((q) => q === abbr || q === raw || (q.length >= 3 && long.startsWith(q)))
}

function entryMatchesGroup(entry: MatchEntry, group: string[], clubMap?: Record<string, string>): boolean {
  return sideMatchesGroup([...entry.team1, ...entry.team2], entry, group, clubMap)
}

// Court-schedule ("Followed by") rows carry a leading order-of-play number in
// their sequenceLabel ("2. Followed by"). Returns that number, or null when the
// row isn't part of a numbered court schedule.
function matchNumberOf(m: MatchEntry): number | null {
  const mm = m.sequenceLabel?.match(/^\s*(\d+)\./)
  return mm ? parseInt(mm[1], 10) : null
}

// Tally the searched player/club's record over a set of already-filtered
// matches: a decided match counts as a win/loss for whichever searched side
// won/lost (a club-derby where both sides match adds one of each), and any
// match without a winner (incl. live/in-progress) counts as unplayed.
export function summarizeSearchResults(
  matches: MatchEntry[],
  query: string,
  clubMap?: Record<string, string>,
): { total: number; won: number; lost: number; unplayed: number } {
  const groups = parseSearchQuery(query)
  const sideSearched = (team: MatchPlayer[], entry: MatchEntry): boolean =>
    groups.length > 0 && groups.every((g) => sideMatchesGroup(team, entry, g, clubMap))
  let won = 0
  let lost = 0
  let unplayed = 0
  for (const m of matches) {
    if (m.winner === null) {
      unplayed++
      continue
    }
    if (sideSearched(m.team1, m)) {
      if (m.winner === 1) won++
      else lost++
    }
    if (sideSearched(m.team2, m)) {
      if (m.winner === 2) won++
      else lost++
    }
  }
  return { total: matches.length, won, lost, unplayed }
}

/** "Sun 4 Oct 2026" for the schedule picture, from the day's ISO date; falls
 *  back to the day tab's own label when the date is missing or malformed. */
export function scheduleDateLabel(day: MatchDay | undefined, fallback: string): string {
  const date = day?.dateIso ? new Date(`${day.dateIso.slice(0, 10)}T12:00:00Z`) : null
  if (!date || Number.isNaN(date.getTime())) return day?.label ?? fallback
  // Some runtimes put a comma after the weekday; drop it so the label is the same everywhere.
  return date.toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }).replace(',', '')
}

/** Does this side of a match satisfy the whole search? Mirrors matchesQuery,
 *  one side at a time. */
export function sideMatchesQuery(
  team: MatchPlayer[],
  entry: MatchEntry,
  query: string,
  clubMap?: Record<string, string>,
): boolean {
  const groups = parseSearchQuery(query)
  return groups.length > 0 && groups.every((g) => sideMatchesGroup(team, entry, g, clubMap))
}

export function matchesQuery(entry: MatchEntry, query: string, clubMap?: Record<string, string>): boolean {
  const groups = parseSearchQuery(query)
  if (groups.length === 0) return true
  return groups.every((g) => entryMatchesGroup(entry, g, clubMap))
}

function isFinalRound(round: string): boolean {
  const t = round.trim().toLowerCase()
  return t === 'final' || t === 'finale'
}

// Native-title tooltip text for a player name span: the base label is the club
// (BAT) or the country code (BWF), with the birth year appended when known —
// e.g. "KBA Club (2011)" or "INA (2013)". Falls back to just the base label
// until the YOB resolves, and to no tooltip when neither is known.
export function playerTooltip(
  club: string | undefined,
  country: string | undefined,
  yob: string | undefined,
): string | undefined {
  const base = club || country
  if (!base) return undefined
  return yob ? `${base} (${yob})` : base
}

function playerMatchesQuery(
  p: { name: string; playerId: string; country?: string },
  queries: string[],
  clubMap?: Record<string, string>,
): boolean {
  if (queries.length === 0) return false
  const nameOrClub = queries.some((q) => {
    if (p.name.toLowerCase().includes(q)) return true
    if (clubMap && p.playerId && (clubMap[p.playerId] ?? '').toLowerCase().includes(q)) return true
    return false
  })
  // Country match is resolved (name/code → code) and compared to the country
  // field exactly, so "Thailand"/"THA" match Thai players without "tha" also
  // catching a player named "Nattha".
  return nameOrClub || queryMatchesCountry(queries, p.country)
}

export default function MatchSchedule({ groups, days, selectedDay, onDayChange, loading, playerQuery, excludeCompleted = false, onExcludeCompletedChange, highlightResults = true, onHighlightResultsChange, highlightMatches = true, showJumpToNext = true, onEventClick, eventToPlayoffDrawNum, playerClubMap, onPlayerClick, onH2HClick, liveCourts, heldFinals, tournamentId, tournamentName, teamLabel, playerSchedule, scheduleUnpublished, showCourtsideBar, playerScheduleStatus, onChooseTournament, onShowFinished, initialUi, linkedMatchKey, onOpenMatchDetail, onClubFilter }: Props) {
  const { t, longRound, lang } = useLanguage()

  // Court-based "Followed by" schedules can be re-sorted by match number: the
  // toggle only appears when the day is court-grouped and rows carry a match
  // number (time-grid days are already time-ordered and have neither).
  const [sortMode, setSortMode] = useState<ScheduleUi['sortMode']>(initialUi?.sortMode ?? 'court')
  // Collapsed schedule groups, keyed by header text (court name / "Match N" /
  // time). Keying by label means each sort mode keeps its own collapse state.
  const [collapsedGroups, setCollapsedGroups] = useState(() => new Set(initialUi?.collapsedGroups))
  const [selectedCategory, setSelectedCategory] = useState('')
  // Event type (BS/BD/GS/GD/XD); combines with the age group above.
  const [selectedDiscipline, setSelectedDiscipline] = useState('')
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false)
  const mobileFiltersRef = useRef<HTMLDivElement>(null)
  const [scheduleJump, setScheduleJump] = useState<{ date: string; key: string; query: string; tournament?: string } | null>(null)
  useEffect(() => { setSelectedCategory(''); setSelectedDiscipline('') }, [tournamentId, selectedDay])
  useEffect(() => {
    if (!mobileFiltersOpen) return
    const onDown = (e: MouseEvent | TouchEvent) => {
      if (mobileFiltersRef.current && !mobileFiltersRef.current.contains(e.target as Node)) setMobileFiltersOpen(false)
    }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setMobileFiltersOpen(false) }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('touchstart', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('touchstart', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [mobileFiltersOpen])
  const toggleGroup = (key: string) =>
    setCollapsedGroups((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  // Birth year per playerId, appended to the name tooltip. BWF players (tagged
  // with a country) resolve in one cached batch; BAT players (no country) resolve
  // by scraping — polite and chunked below. Reset when the tournament changes so
  // one tournament's ids never leak into another's tooltips.
  const [yobByPid, setYobByPid] = useState<Record<string, string>>({})
  const yobAttempted = useRef<Set<string>>(new Set())
  useEffect(() => {
    setYobByPid({})
    yobAttempted.current = new Set()
  }, [tournamentId])

  // BWF: one batch call, YOB from date-of-birth. The endpoint caches forever, so
  // repeat days resolve instantly.
  const bwfIdsKey = useMemo(() => {
    const ids = new Set<string>()
    for (const g of groups) {
      for (const m of g.matches) {
        for (const p of [...m.team1, ...m.team2]) {
          if (p.playerId && p.country) ids.add(p.playerId)
        }
      }
    }
    return Array.from(ids).sort().join(',')
  }, [groups])
  useEffect(() => {
    if (!bwfIdsKey) return
    let cancelled = false
    // In batches: the server looks up only so many unknown players a request,
    // and fetchBwfAges asks again for the rest. A failure leaves the map as it
    // is — the tooltip falls back to country only.
    void fetchBwfAges(bwfIdsKey.split(','), {
      cancelled: () => cancelled,
      onBatch: (data) => {
        const map: Record<string, string> = {}
        for (const [id, info] of Object.entries(data)) {
          const yob = info?.dob?.slice(0, 4)
          if (yob) map[id] = yob
        }
        if (Object.keys(map).length) setYobByPid((prev) => ({ ...prev, ...map }))
      },
    })
    return () => { cancelled = true }
  }, [bwfIdsKey])

  // BAT: no country, and YOB isn't batch-available upstream, so the server
  // scrapes it and caches it for good. This browser also remembers every year
  // it has been told (lib/yobClient), so a repeat view asks for nothing; what
  // is missing is asked for in one request for the whole day, repeated only
  // while the server still has players to look up. Tooltips fill in as
  // answers arrive.
  const batIdsKey = useMemo(() => {
    if (!tournamentId) return ''
    const ids = new Set<string>()
    for (const g of groups) {
      for (const m of g.matches) {
        for (const p of [...m.team1, ...m.team2]) {
          if (p.playerId && !p.country) ids.add(p.playerId)
        }
      }
    }
    return Array.from(ids).sort().join(',')
  }, [groups, tournamentId])
  useEffect(() => {
    if (!BAT_YOB_LOOKUP_ENABLED || !batIdsKey || !tournamentId) return
    const ids = batIdsKey.split(',')
    // Birth years this browser was already told, on this or an earlier visit.
    const known = loadStoredYobs(tournamentId)
    const have: Record<string, string> = {}
    for (const id of ids) {
      if (known[id]) {
        have[id] = known[id]
        yobAttempted.current.add(id)
      }
    }
    if (Object.keys(have).length) setYobByPid((prev) => ({ ...prev, ...have }))

    const pending = ids.filter((id) => !yobAttempted.current.has(id))
    if (pending.length === 0) return
    let cancelled = false
    // Ids are marked attempted only once the server has answered for them, so
    // a day switch that cancels this leaves the rest to be asked for next time.
    fetchBatYobs(tournamentId, pending, {
      onYears: (years) => setYobByPid((prev) => ({ ...prev, ...years })),
      isCancelled: () => cancelled,
    }).then((attempted) => attempted.forEach((id) => yobAttempted.current.add(id)))
    return () => { cancelled = true }
  }, [batIdsKey, tournamentId])

  // Multi-venue events (one tournament spread over two gyms) can be narrowed
  // to a single venue. The filter is applied to the groups themselves rather
  // than at render time, so everything derived below — the playing-order
  // "up next" count, the jump-to-next target, the schedule picture — sees only
  // the selected venue's matches.
  const venues = useMemo(() => collectVenues(groups), [groups])
  const venueSelectId = useId()
  const [selectedVenue, setSelectedVenue] = useState(initialUi?.selectedVenue ?? ALL_VENUES)
  const venueTournament = useRef(tournamentId)
  useEffect(() => {
    if (tournamentId === venueTournament.current) return
    venueTournament.current = tournamentId
    setSelectedVenue(ALL_VENUES)
  }, [tournamentId])
  // A day that doesn't use the picked venue (or a tournament with one venue)
  // shows everything instead of an empty schedule.
  const activeVenue = venues.includes(selectedVenue) ? selectedVenue : ALL_VENUES
  const venueGroups = useMemo(
    () => filterGroupsByVenue(groups, activeVenue),
    [groups, activeVenue],
  )

  const hasCourtSchedule = useMemo(
    () =>
      venueGroups.some((g) => g.type === 'court') &&
      venueGroups.some((g) => g.matches.some((m) => matchNumberOf(m) !== null)),
    [venueGroups],
  )
  // In "by match #" mode, flatten every court group and re-group by the match
  // number so "Match 1" lists the first match on each court, "Match 2" the
  // second, etc. Rows without a number sink to a trailing group. Any other case
  // (default, or non-court days) renders the groups untouched.
  const displayGroups = useMemo<MatchScheduleGroup[]>(() => {
    if (sortMode !== 'matchNum' || !hasCourtSchedule) return venueGroups
    const byNum = new Map<number, MatchEntry[]>()
    const noNum: MatchEntry[] = []
    for (const g of venueGroups) {
      for (const m of g.matches) {
        const n = matchNumberOf(m)
        if (n === null) { noNum.push(m); continue }
        const arr = byNum.get(n)
        if (arr) arr.push(m)
        else byNum.set(n, [m])
      }
    }
    const out: MatchScheduleGroup[] = Array.from(byNum.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([n, ms]) => ({ type: 'time', time: `Match ${n}`, matches: ms }))
    if (noNum.length) out.push({ type: 'time', time: '—', matches: noNum })
    return out
  }, [venueGroups, sortMode, hasCourtSchedule])

  const openedLink = useRef<string>()
  useEffect(() => {
    if (!linkedMatchKey) {
      openedLink.current = undefined
      return
    }
    if (loading || openedLink.current === linkedMatchKey) return
    if (!groups.some(group => group.matches.some(match => scheduleMatchKey(match) === linkedMatchKey))) return
    openedLink.current = linkedMatchKey
    setSelectedVenue(ALL_VENUES)
    setSelectedCategory('')
    setSelectedDiscipline('')
    setScheduleJump({ date: selectedDay, key: linkedMatchKey, query: playerQuery, tournament: tournamentId })
  }, [linkedMatchKey, groups, loading, selectedDay, playerQuery, tournamentId])

  // The destination may be on another day, in a collapsed group, or hidden
  // by the venue filter. Wait for the selected day's actual card to render.
  useEffect(() => {
    if (!scheduleJump) return
    if (scheduleJump.query !== playerQuery || scheduleJump.tournament !== tournamentId) {
      setScheduleJump(null)
      return
    }
    if (loading || scheduleJump.date !== selectedDay) return
    const target = displayGroups.find(group => group.matches.some(m => scheduleMatchKey(m) === scheduleJump.key))
    if (!target) {
      setScheduleJump(null)
      return
    }
    const header = target.type === 'court' ? target.court : target.time
    if (collapsedGroups.has(header)) {
      setCollapsedGroups(prev => new Set(Array.from(prev).filter(key => key !== header)))
      return
    }
    const card = Array.from(containerRef.current?.querySelectorAll<HTMLElement>('[data-schedule-match-key]') ?? [])
      .find(el => el.dataset.scheduleMatchKey === scheduleJump.key)
    if (card) {
      card.focus({ preventScroll: true })
      card.scrollIntoView?.({ block: 'center' })
    }
    setScheduleJump(null)
  }, [scheduleJump, playerQuery, tournamentId, selectedDay, displayGroups, collapsedGroups, loading, excludeCompleted])

  function jumpToScheduledMatch(item: PlayerScheduleMatch, showFinished: boolean) {
    setSelectedVenue(ALL_VENUES)
    if (showFinished) onShowFinished?.()
    setScheduleJump({ date: item.day.date, key: scheduleMatchKey(item.match), query: playerQuery, tournament: tournamentId })
    if (item.day.date !== selectedDay) onDayChange(item.day.date)
  }

  const { targetKey, registerTargetRef, isTargetInView, scrollToTarget } =
    useFirstUnplayed(displayGroups, playerQuery, playerClubMap)
  const playingOrder = useMemo(
    () => computePlayingOrder({ groups: venueGroups, liveByCourt: liveCourts ?? null }),
    [venueGroups, liveCourts],
  )
  // Scorelines to render: live courts plus any held finals. Kept separate from
  // the map handed to computePlayingOrder above, which must see live courts
  // only.
  const liveForRender = useMemo(
    () => (liveCourts ? mergeLiveView({ courts: liveCourts, finals: heldFinals ?? new Map() }) : null),
    [liveCourts, heldFinals],
  )
  const seenMatchIds = useRef<Set<string>>(new Set())
  const nextOppMap = useMemo(() => buildNextOppMap(displayGroups), [displayGroups])
  const [hoveredKey, setHoveredKey] = useState<string | null>(null)
  const [lockedKey, setLockedKey] = useState<string | null>(null)
  // Now Playing pills flipped to show when the match went on court, by matchKeyFor.
  const [onCourtShown, setOnCourtShown] = useState<Set<string>>(new Set())

  const matchKeyFor = (m: MatchEntry): string => {
    const a = m.team1[0]?.playerId ?? ''
    const b = m.team2[0]?.playerId ?? ''
    return `${m.drawNum}|${m.round}|${a}|${b}`
  }

  const matchByKey = useMemo(() => {
    const map = new Map<string, MatchEntry>()
    for (const g of venueGroups) for (const m of g.matches) map.set(matchKeyFor(m), m)
    return map
  }, [venueGroups])

  // Time-grouped matches don't carry m.scheduledTime — only the parent
  // group.time has it. We index per-match here so the share capture can
  // inject the scheduled time even for time-grouped matches. BWF's
  // scheduledTime is the raw "YYYY-MM-DD HH:MM:SS"; the share stamp already
  // renders the date separately, so collapse to HH:MM here.
  const matchTimeByKey = useMemo(() => {
    const map = new Map<string, string>()
    for (const g of venueGroups) {
      for (const m of g.matches) {
        const raw = m.scheduledTime || (g.type === 'time' ? g.time : '')
        if (!raw) continue
        const hhmm = raw.match(/(\d{2}):(\d{2})/)
        map.set(matchKeyFor(m), hhmm ? `${hhmm[1]}:${hhmm[2]}` : raw)
      }
    }
    return map
  }, [venueGroups])

  const containerRef = useRef<HTMLDivElement>(null)
  const preparedFileRef = useRef<File | null>(null)

  // Resolve the page's font embed CSS once on mount. This is the slow part
  // of html-to-image (~1s on iOS Safari first time), so doing it ahead of
  // time means the first long-press capture finishes inside the 1s hold
  // window — without this, the first share on a cold page silently fails.
  useEffect(() => {
    prewarmFontEmbedCSS()
  }, [])

  useLongPress(containerRef, {
    targetSelector: '.ms-match',
    holdMs: 1000,
    pressClass: 'ms-match--pressing',
    readyClass: 'ms-match--ready',
    onPressStart: (el) => {
      preparedFileRef.current = null
      if (!tournamentName) return
      const key = el.dataset.matchKey
      if (!key) return
      const m = matchByKey.get(key)
      if (!m) return
      const filename = buildFilename(tournamentName, m.draw)
      const scheduledTime = matchTimeByKey.get(key)
      const scheduledDateLabel = days.find((d) => d.date === selectedDay)?.label
      captureMatchImageFile({ matchEl: el, tournamentName, filename, scheduledTime, scheduledDateLabel })
        .then((file) => { preparedFileRef.current = file })
        .catch((err) => { console.warn('captureMatchImageFile failed', err) })
    },
    onFire: (el) => {
      const key = el.dataset.matchKey
      if (!key || !tournamentName) return
      const m = matchByKey.get(key)
      if (!m) return
      track('match_shared_as_image', {
        tournament_id: tournamentId,
        match_id: key,
        round_name: m.round,
        draw_id: m.drawNum,
      })
      const file = preparedFileRef.current
      if (!file) return
      // Synchronous: preserve iOS Safari transient activation for navigator.share().
      shareFile({ file })
    },
  })

  const recordMatchView = (m: MatchEntry): void => {
    const id = matchKeyFor(m)
    if (seenMatchIds.current.has(id)) return
    seenMatchIds.current.add(id)
    track('match_viewed', {
      tournament_id: tournamentId,
      match_id: id,
      round_name: m.round,
      draw_id: m.drawNum,
      is_live: !!m.nowPlaying,
      is_completed: m.winner !== null,
    })
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLockedKey(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Subscribing re-renders the schedule when the alias table is replaced, so
  // the filtering and highlighting below pick up the new aliases.
  useSearchAliasesVersion()
  const queries = expandSearchQuery(playerQuery)
  const nameCls = (p: { name: string; playerId: string }) => {
    const cls: string[] = []
    if ((onOpenMatchDetail || onPlayerClick) && p.playerId) cls.push('pm-player-link')
    if (highlightMatches && queries.length > 0 && playerMatchesQuery(p, queries, playerClubMap)) cls.push('ms-player-highlight')
    return cls.join(' ')
  }
  const flag = (p: { countryFlagUrl?: string }) =>
    p.countryFlagUrl ? <img className="ms-flag" src={p.countryFlagUrl} alt="" /> : null
  // Native title tooltip on desktop name spans: club for BAT (via
  // playerClubMap), "COUNTRY (YOB)" for BWF (no club concept; YOB fetched lazily
  // from /api/bwf/player-ages below).
  const teamTooltip = (p: { playerId: string; country?: string }): string | undefined => {
    const club = playerClubMap && p.playerId ? playerClubMap[p.playerId] : undefined
    const yob = p.playerId ? yobByPid[p.playerId] : undefined
    return playerTooltip(club, p.country, yob)
  }

  const renderTbdOpp = (candidates: MatchPlayer[][]) => (
    <div className="ms-tbd-opp">
      {candidates.map((team, i) => (
        <span key={i}>
          {i > 0 && <span className="ms-tbd-or"> {t('tbdOr')} </span>}
          {team.map((p, j) => (
            <span key={j}>
              {j > 0 && '/'}
              <span>{p.name}</span>
            </span>
          ))}
        </span>
      ))}
    </div>
  )

  const renderResultStatus = (match: MatchEntry) => {
    const status = match.walkover ? 'walkover' : match.retired ? 'matchResultRetired' : null
    return status ? <span className="wo-pill ms-result-status">{t(status)}</span> : null
  }

  const renderMatch = (m: MatchEntry, gi: number, mi: number, group: MatchScheduleGroup) => {
    const matchKey = `${gi}-${mi}`
    const isTarget = matchKey === targetKey
    const position = playingOrder.get(matchKey) ?? null
    const finalMedal = isFinalRound(m.round)
    const live = liveForRender ? matchLiveCourt(m, liveForRender) : null
    // A held final is a result, not a match in play: it must not get the LIVE
    // badge, and it must not get the nowPlaying pulse either — the schedule
    // scrape still says nowPlaying until the refetch lands.
    const isHeldFinal = live?.heldFinal === true
    const isLive = live !== null && !isHeldFinal
    const medal = (team: 1 | 2) => {
      if (m.winner !== team || !finalMedal) return null
      return <span className="ms-medal" aria-hidden="true">🥇</span>
    }
    const winnerCheck = (team: 1 | 2) => m.winner === team && (
      <span className="ms-winner-check" role="img" aria-label={t('winner')} title={t('winner')}>✓</span>
    )
    const { completedSets: liveCompleted, currentT1, currentT2 } = liveProgress(live)
    // A walkover is a result, not a played score. Retirement keeps whatever
    // scores were reported, including a partially played game.
    const sets = m.walkover ? [] : live?.setScores?.length ? liveCompleted : m.scores
    const boardSets1 = sets.map(s => s.t1)
    const boardSets2 = sets.map(s => s.t2)
    const hasCurrentScores = !m.walkover && (currentT1 != null || currentT2 != null)
    const liveText = hasCurrentScores && currentT1 != null && currentT2 != null ? currentT1 + '-' + currentT2 : null
    const useScoreColumns = m.walkover || m.retired || sets.length > 0 || hasCurrentScores
    const activeKey = lockedKey ?? hoveredKey
    const isActive = matchKey === activeKey
    const isNextOpp = activeKey !== null && nextOppMap.get(activeKey) === matchKey
    const matchCls = [
      'ms-match',
      useScoreColumns ? 'ms-match--score-columns' : '',
      isActive ? 'ms-match--active' : '',
      isNextOpp ? 'ms-match--next-opp' : '',
    ].filter(Boolean).join(' ')
    // Prefer the scrape's friendly label ("Court - 5") over SignalR's bare
    // "5", but the scrape sometimes ships the literal "Now playing" stub
    // instead of a court — fall back to live.courtName in that case.
    const assignedLabel = upcomingCourt(m)
    const groupCourt = group.type === 'court' ? group.court : ''
    const liveCourt = splitAssignedCourt(live?.courtName, true)
    const matchCourt = splitAssignedCourt(assignedLabel, true)
    const court = matchCourt ?? (!courtIsTba(m.sequenceLabel) ? splitAssignedCourt(groupCourt, true) : null) ?? liveCourt
    // Keep the venue available even when SignalR supplies only a court ID.
    const venue = court?.venue || (court && !matchCourt ? assignedLabel : '')
    const courtLabel = group.type === 'time' ? (assignedLabel || live?.courtName || '') : ''
    const courtBadge = court && t('courtBadge').replace('{id}', court.number)
    const durationLabel = m.winner !== null && m.duration ? m.duration : ''
    // When the scoreline was published, Bangkok time to line up with BAT's
    // own schedule times. Only results the server saw arrive carry one.
    const publishedAt = m.winner !== null && m.resultAt
      ? new Date(m.resultAt).toLocaleTimeString('en-GB', { timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit' })
      : ''
    const resultLabel = [durationLabel, publishedAt].filter(Boolean).join(' · ')
    const resultTitle = publishedAt ? `${t('resultPublishedAt')} ${publishedAt}` : undefined
    // When the match first showed up Now Playing, on the same clock.
    const onCourtAt = m.winner === null && m.nowPlaying && m.playingAt
      ? new Date(m.playingAt).toLocaleTimeString('en-GB', { timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit' })
      : ''
    const onCourtTitle = onCourtAt ? `${t('onCourtSince')} ${onCourtAt}` : undefined
    const openDetail = (e: React.MouseEvent<HTMLElement>, detail: MatchDetail) => {
      e.stopPropagation()
      recordMatchView(m)
      const card = e.currentTarget.closest('.ms-match')
      if (card && onOpenMatchDetail) {
        onOpenMatchDetail(detail, {
          key: scheduleMatchKey(m),
          top: card.getBoundingClientRect().top,
          scrollY: window.scrollY,
          ui: { sortMode, selectedVenue, collapsedGroups: Array.from(collapsedGroups) },
        }, m)
      } else if (detail.kind === 'player') onPlayerClick?.(detail.playerId)
      else if (detail.kind === 'h2h') onH2HClick?.(detail.path, m)
      else onEventClick?.(detail.drawNum, detail.round)
    }
    const canOpenPlayer = !!(onOpenMatchDetail || onPlayerClick)

    return (
    <div
      key={matchKey}
      ref={isTarget ? registerTargetRef : undefined}
      className={matchCls}
      data-match-key={matchKeyFor(m)}
      data-schedule-match-key={scheduleMatchKey(m)}
      tabIndex={-1}
      onMouseEnter={() => setHoveredKey(matchKey)}
      onMouseLeave={() => setHoveredKey(null)}
      onClick={() => setLockedKey((prev: string | null) => prev === matchKey ? null : matchKey)}
    >
      <div className="ms-meta">
        {isLive && <span className="ms-live-badge">{t('live')}</span>}
        {(() => {
          // Round-robin matches deep-link to the parent event's playoff drawNum
          // (which the page handler treats as a bundle and switches to the
          // EventBundleView). Falls back to the literal drawNum otherwise.
          const targetDrawNum = m.eventName && eventToPlayoffDrawNum?.[m.eventName]
            ? eventToPlayoffDrawNum[m.eventName]
            : m.drawNum
          const canClick = !!(onOpenMatchDetail || onEventClick) && !!targetDrawNum
          return (
            <span
              className={`ms-event${canClick ? ' ms-event--link' : ''}`}
              title={m.draw}
              onClick={canClick ? (e) => openDetail(e, { kind: 'bracket', drawNum: targetDrawNum, round: m.round }) : undefined}
            >{m.draw}</span>
          )
        })()}
        <span className="ms-round">{longRound(m.round)}</span>
        {m.winner === null && renderResultStatus(m)}
        {courtBadge && <span className="ms-court-badge">{courtBadge}</span>}
        {venue && <span className="ms-court ms-d" title={venue}>{venue}</span>}
        {!courtBadge && courtLabel && <span className={`ms-court${sortMode === 'matchNum' ? ' ms-court--accent' : ' ms-d'}`}>{courtLabel}</span>}
        {resultLabel && <span className="ms-duration ms-d" title={resultTitle}>{resultLabel}</span>}
        {sortMode === 'matchNum'
          ? (() => {
              // "By match #" mode: the group header already reads "Match N", so
              // drop the redundant "Match N. Followed by" label and surface just
              // the estimated start time as "Est. HH:MM".
              const hhmm = m.scheduledTime?.match(/(\d{1,2}:\d{2})/)
              return hhmm ? <span className="ms-seq ms-seq--est">Est. {hhmm[1]}</span> : null
            })()
          : m.sequenceLabel && (() => {
              // BAT court-schedule rows start with a match number ("N. ..."):
              // prefix "Match ". For "Followed by" rows, also append the source's
              // estimated start time as "(~HH:MM)" when present.
              let label = m.sequenceLabel
              if (/^\d+\.\s/.test(label)) {
                const hhmm = /\bfollowed by\b/i.test(label)
                  ? m.scheduledTime?.match(/(\d{1,2}:\d{2})/)
                  : null
                label = `Match ${label}${hhmm ? ` (~${hhmm[1]})` : ''}`
              }
              return <span className="ms-seq">{label}</span>
            })()}
        {m.nowPlaying && !isLive && !isHeldFinal && (
          <span className="ms-now-playing-wrap">
            <span className="ms-now-playing" title={t('nowPlaying')} />
            {onCourtAt
              ? (
                <button
                  type="button"
                  className="ms-now-playing-pill ms-now-playing-pill--toggle"
                  title={onCourtTitle}
                  aria-pressed={onCourtShown.has(matchKeyFor(m))}
                  onClick={(e) => {
                    e.stopPropagation()
                    setOnCourtShown((prev) => {
                      const next = new Set(prev)
                      if (!next.delete(matchKeyFor(m))) next.add(matchKeyFor(m))
                      return next
                    })
                  }}
                >{onCourtShown.has(matchKeyFor(m)) ? onCourtTitle : t('nowPlaying')}</button>
              )
              : <span className="ms-now-playing-pill">{t('nowPlaying')}</span>}
          </span>
        )}
        {m.h2hUrl && (onOpenMatchDetail || onH2HClick) && m.team1.length > 0 && m.team2.length > 0 && (
          <button
            className="ms-h2h-inline"
            onClick={(e) => openDetail(e, { kind: 'h2h', path: m.h2hUrl! })}
            title={t('h2hButton')}
          >{t('h2hButton')}</button>
        )}
        {position !== null && (
          <span
            className={`ms-order-pill${position === 1 ? ' ms-order-pill--next' : ''}`}
          >
            {position === 1
              ? t('playingOrderNext')
              : t('playingOrderAway').replace('{n}', String(position))}
          </span>
        )}
      </div>

      <div className={`ms-team ms-team--1 ms-d${m.winner === 1 ? ' winner' : ''}`}>
        {m.team1.length === 0 && m.team2.length > 0 && m.tbdOpponents && m.tbdOpponents.length > 0
          ? renderTbdOpp(m.tbdOpponents)
          : m.team1.map((p, i) => (
              <div key={i}>{flag(p)}<span className={nameCls(p)} title={teamTooltip(p)} onClick={canOpenPlayer && p.playerId ? (e) => openDetail(e, { kind: 'player', playerId: p.playerId }) : undefined}>{medal(1)}{p.name}</span>{i === 0 && m.winner === 1 && winnerCheck(1)}</div>
            ))}
      </div>
      <div className="ms-score ms-d">
        {(() => {
          if (m.walkover || m.retired) return null
          if (sets.length === 0 && !liveText) return <span>{t('vsMatch')}</span>
          return (
            <>
              {sets.map((s, i) => {
                const t1Lost = m.winner !== null && s.t1 < s.t2
                const t2Lost = m.winner !== null && s.t2 < s.t1
                return (
                  <span key={i}>
                    {i > 0 && ', '}
                    <span className={t1Lost ? 'ms-score-lost' : ''}>{s.t1}</span>
                    -
                    <span className={t2Lost ? 'ms-score-lost' : ''}>{s.t2}</span>
                  </span>
                )
              })}
              {liveText && sets.length > 0 && <span>, </span>}
              {/* key={liveText} forces a fresh DOM node on every value change so
                  the CSS animation replays from scratch. */}
              {liveText && <span key={liveText} className="set-live">{liveText}</span>}
            </>
          )
        })()}
      </div>
      <div className={`ms-team ms-team--2 ms-d${m.winner === 2 ? ' winner' : ''}`}>
        {m.team2.length === 0 && m.team1.length > 0 && m.tbdOpponents && m.tbdOpponents.length > 0
          ? renderTbdOpp(m.tbdOpponents)
          : m.team2.map((p, i) => (
              <div key={i}>{flag(p)}<span className={nameCls(p)} title={teamTooltip(p)} onClick={canOpenPlayer && p.playerId ? (e) => openDetail(e, { kind: 'player', playerId: p.playerId }) : undefined}>{medal(2)}{p.name}</span>{i === 0 && m.winner === 2 && winnerCheck(2)}</div>
            ))}
      </div>

      <div className="ms-board ms-m">
        <div className={`ms-board-row${m.winner === 1 ? ' winner' : ''}`}>
          <div className="ms-board-players">
            {m.team1.length === 0 && m.team2.length > 0 && m.tbdOpponents && m.tbdOpponents.length > 0
              ? renderTbdOpp(m.tbdOpponents)
              : m.team1.map((p, i) => <div key={i}>{flag(p)}<span className={nameCls(p)} title={teamTooltip(p)} onClick={canOpenPlayer && p.playerId ? (e) => openDetail(e, { kind: 'player', playerId: p.playerId }) : undefined}>{medal(1)}{p.name}</span></div>)}
          </div>
          {m.winner === 2 && renderResultStatus(m)}
          {winnerCheck(1)}
          {boardSets1.map((v, i) => {
            const opponentScore = boardSets2[i]
            const lost = m.winner !== null && opponentScore != null && v < opponentScore
            return <span key={i} className={'ms-board-set' + (lost ? ' ms-board-set--lost' : '')}>{v}</span>
          })}
          {hasCurrentScores && (
            <span key={currentT1 ?? 'pending'} className={'ms-board-set' + (currentT1 != null ? ' live' : '')}>
              {currentT1 ?? '–'}
            </span>
          )}
        </div>
        <div className={`ms-board-row${m.winner === 2 ? ' winner' : ''}`}>
          <div className="ms-board-players">
            {m.team2.length === 0 && m.team1.length > 0 && m.tbdOpponents && m.tbdOpponents.length > 0
              ? renderTbdOpp(m.tbdOpponents)
              : m.team2.map((p, i) => <div key={i}>{flag(p)}<span className={nameCls(p)} title={teamTooltip(p)} onClick={canOpenPlayer && p.playerId ? (e) => openDetail(e, { kind: 'player', playerId: p.playerId }) : undefined}>{medal(2)}{p.name}</span></div>)}
          </div>
          {m.winner === 1 && renderResultStatus(m)}
          {winnerCheck(2)}
          {boardSets2.map((v, i) => {
            const opponentScore = boardSets1[i]
            const lost = m.winner !== null && opponentScore != null && v < opponentScore
            return <span key={i} className={'ms-board-set' + (lost ? ' ms-board-set--lost' : '')}>{v}</span>
          })}
          {hasCurrentScores && (
            <span key={currentT2 ?? 'pending'} className={'ms-board-set' + (currentT2 != null ? ' live' : '')}>
              {currentT2 ?? '–'}
            </span>
          )}
        </div>
      </div>

      {(() => {
        // In "by match #" mode the court moves into the meta row (red, before
        // the estimated time), so drop it from the mobile footer to avoid
        // showing it twice.
        const footerCourt = courtBadge ? venue : sortMode === 'matchNum' ? '' : courtLabel
        if (!footerCourt && !resultLabel) return null
        return (
          <div className="ms-footer ms-m">
            {footerCourt && <span className="ms-court">{footerCourt}</span>}
            {resultLabel && <span className="ms-duration" title={resultTitle}>{resultLabel}</span>}
          </div>
        )
      })()}
    </div>
    )
  }

  const activeMatchDay = days.find(d => d.date === selectedDay)
  const localizedDayLabel = (day: MatchDay | undefined, fallback: string) => {
    const date = new Date((day?.dateIso ?? '') + 'T12:00:00Z')
    return Number.isNaN(date.getTime()) ? day?.label ?? fallback :
      date.toLocaleDateString(lang === 'th' ? 'th-TH' : 'en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' })
  }
  const dateLabel = localizedDayLabel(activeMatchDay, selectedDay)
  const todayIso = getTodayIso()
  const tomorrowIso = new Date(Date.parse(todayIso + 'T12:00:00Z') + 86_400_000).toISOString().slice(0, 10)
  const hasNearDay = days.some(d => d.dateIso === todayIso || d.dateIso === tomorrowIso)
  // Avoid calling a result the latest until all dates have answered. An
  // available upcoming match remains useful while further dates load.
  const featured = playerSchedule?.next ?? (playerScheduleStatus === 'ready' ? playerSchedule?.latest : undefined)
  const showLatest = !!featured && !playerSchedule?.next
  const confirmedNext = playerSchedule?.next
  const conditionalRound = confirmedNext?.match.winnerNextRound
  const courtsideBar = showCourtsideBar && selectedDay !== 'stats' && confirmedNext
  const featuredCourt = upcomingCourt(featured?.match ?? {})
  const featuredAssignment = splitAssignedCourt(featuredCourt, true)
  const hasQuery = playerQuery.trim() !== ''
  const matchEmptyCopy = selectedDay && days.length > 0 && (hasQuery || excludeCompleted)
    ? t(hasQuery ? (excludeCompleted ? 'noUnfinishedSearchMatchesOnDate' : 'noSearchMatchesOnDate') : 'noUnfinishedMatchesOnDate')
      .replace('{date}', dateLabel)
    : t(hasQuery ? 'searchNotFound' : 'noMatchesScheduled')

  return (
    <div className={"match-schedule" + (courtsideBar ? " match-schedule--courtside" : "")} ref={containerRef}>
      {selectedDay !== 'stats' && playerSchedule && (
        <section className="mb-3 rounded-md border border-[var(--border)] bg-[var(--surface)] p-3 text-sm text-[var(--fg)]"
          aria-label={t(showLatest ? 'latestResult' : 'nextScheduledMatch')}>
          {showLatest && <p className="mb-1 text-xs">{t('noNextMatchPublished')}</p>}
          {featured && (
            <>
              <p className="font-semibold">{t(showLatest ? 'latestResult' : 'nextScheduledMatch')}</p>
              <p>{localizedDayLabel(featured.day, featured.day.label)} · {featured.time || t('timeToBeConfirmed')}</p>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <p className="break-words">{[featured.match.eventName || featured.match.draw, longRound(featured.match.round)].filter(Boolean).join(' · ')}</p>
                {featuredAssignment && <span className="ms-court-badge">{t('courtBadge').replace('{id}', featuredAssignment.number)}</span>}
                {showLatest && renderResultStatus(featured.match)}
              </div>
              {(featuredAssignment ? featuredAssignment.venue : featuredCourt) && (
                <p className="break-words text-xs text-[var(--muted)]">{featuredAssignment ? featuredAssignment.venue : featuredCourt}</p>
              )}
              <p className="break-words">{featured.opponent ? 'vs. ' + featured.opponent : t('opponentToBeConfirmed')}</p>
              {showLatest && !featured.match.walkover && featured.match.scores.length > 0 && (
                <p>{featured.match.scores.map(({ t1, t2 }) => t1 + '–' + t2).join(', ')}</p>
              )}
              <button type="button" onClick={() => jumpToScheduledMatch(featured, showLatest)}
                className="mt-1 min-h-[44px] rounded-md border border-[var(--border)] px-3 font-semibold hover:bg-[var(--border)]">
                {t('goToScheduleMatch')}
              </button>
              {conditionalRound && (
                <p className="mt-2 border-t border-[var(--border)] pt-2 text-xs">
                  {t('conditionalWinnerRound').replace('{round}', longRound(conditionalRound))}
                </p>
              )}
            </>
          )}
          <p role="status" className="text-xs">
            {playerScheduleStatus === 'loading' ? t('checkingTournamentDates') :
              playerScheduleStatus === 'partial' ? t('partialTournamentSchedule') :
              !featured ? t('noNextMatchPublished') : ''}
          </p>
        </section>
      )}

      {(days.length > 0 || selectedDay === 'stats') && (
        <div className={"match-schedule__day-tabs" + (hasNearDay ? " match-schedule__day-tabs--relative" : "")}>
          <button
            key="__stats__"
            onClick={() => { setScheduleJump(null); onDayChange('stats') }}
            className={[
              'match-schedule__day-tab',
              'match-schedule__day-tab--stats',
              selectedDay === 'stats' ? 'active' : '',
            ].filter(Boolean).join(' ')}
            title={t('tournamentStats')}
            aria-label={t('tournamentStats')}
          >
            📊
          </button>
          {days.map((d) => {
            const today = d.dateIso === todayIso
            const relative = today ? t('matchDayToday') : d.dateIso === tomorrowIso ? t('matchDayTomorrow') : ''
            const hasPlayer = playerSchedule?.matchDates?.includes(d.date)
            const accessibleDate = relative || hasPlayer
              ? [relative, d.label, hasPlayer && t('matchDayHasPlayer')].filter(Boolean).join(', ')
              : undefined
            return (
              <button
                key={d.date}
                onClick={() => { setScheduleJump(null); onDayChange(d.date) }}
                aria-pressed={d.date === selectedDay}
                aria-current={today ? 'date' : undefined}
                aria-label={accessibleDate}
                title={hasPlayer ? t('matchDayHasPlayer') : undefined}
                className={[
                  'match-schedule__day-tab',
                  d.date === selectedDay ? 'active' : '',
                  d.hasMatches === false && !hasPlayer ? 'empty' : '',
                ].filter(Boolean).join(' ')}
              >
                {relative && <span aria-hidden="true" className="ms-date-relative">{relative}</span>}
                {d.label}
                {hasPlayer && <span aria-hidden="true" className="ms-date-player-dot" />}
              </button>
            )
          })}
        </div>
      )}

      {selectedDay === 'stats' && tournamentId && (
        <TournamentStatsPanel
          tournamentId={tournamentId}
          tournamentName={tournamentName}
          onPlayerClick={onPlayerClick}
          onClubFilter={onClubFilter}
        />
      )}

      {selectedDay !== 'stats' && loading && (
        <div className="p-8 text-center text-gray-400 text-sm">
          <span className="inline-block w-3.5 h-3.5 border-2 border-current border-t-transparent rounded-full animate-spin mr-2 align-[-2px]" />
          {t('loadingMatches')}
        </div>
      )}

      {selectedDay !== 'stats' && !loading && venueGroups.length === 0 && (
        <div className="p-8 text-center text-gray-400 text-sm">
          {!tournamentId && onChooseTournament ? (
            <button type="button" className="min-h-[44px] underline text-[var(--fg)]" onClick={onChooseTournament}>
              {t('chooseTournamentToSeeMatches')}
            </button>
          ) : scheduleUnpublished ? t('scheduleNotPublishedYet') : matchEmptyCopy}
        </div>
      )}

      {/* Row A0: event type chips (BS/BD/GS/GD/XD; BWF's MS/MD/WS/WD map onto these) */}
      {selectedDay !== 'stats' && !loading && (() => {
        const disciplines = collectScheduleDisciplines(venueGroups)
        if (disciplines.length < 2) return null
        const activeDisc = (disciplines as string[]).includes(selectedDiscipline) ? selectedDiscipline : ''
        return (
          <div className="flex flex-nowrap overflow-x-auto no-scrollbar sm:flex-wrap items-center gap-1.5 mb-2" role="group" aria-label={t('disciplineFilter')}>
            <button
              type="button"
              onClick={() => setSelectedDiscipline('')}
              aria-pressed={activeDisc === ''}
              className={`match-schedule__day-tab${activeDisc === '' ? ' active' : ''}`}
            >
              {t('categoryAll')}
            </button>
            {disciplines.map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => setSelectedDiscipline((prev) => (prev === d ? '' : d))}
                aria-pressed={activeDisc === d}
                className={`match-schedule__day-tab${activeDisc === d ? ' active' : ''}`}
              >
                {d}
              </button>
            ))}
          </div>
        )
      })()}

      {/* Row A: Horizontal scrollable Category chips */}
      {selectedDay !== 'stats' && !loading && (() => {
        const categories = collectScheduleCategories(venueGroups)
        if (categories.length < 2) return null
        const activeCat = categories.includes(selectedCategory) ? selectedCategory : ''
        return (
          <div className="flex flex-nowrap overflow-x-auto no-scrollbar sm:flex-wrap items-center gap-1.5 mb-2" role="group" aria-label={t('eventType')}>
            <button
              type="button"
              onClick={() => setSelectedCategory('')}
              aria-pressed={activeCat === ''}
              className={`match-schedule__day-tab${activeCat === '' ? ' active' : ''}`}
            >
              {t('categoryAll')}
            </button>
            {categories.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setSelectedCategory((prev) => (prev === cat ? '' : cat))}
                aria-pressed={activeCat === cat}
                className={`match-schedule__day-tab${activeCat === cat ? ' active' : ''}`}
              >
                {cat}
              </button>
            ))}
          </div>
        )
      })()}

      {/* Row B: Unified controls bar — Venue + Sort always visible;
          Highlight & Hide finished inline on desktop or inside Filters popover on mobile */}
      {selectedDay !== 'stats' && !loading && (venues.length > 1 || onHighlightResultsChange || onExcludeCompletedChange || (venueGroups.length > 0 && hasCourtSchedule) || tournamentId) && (() => {
        const hasFilterOptions = !!onHighlightResultsChange || !!onExcludeCompletedChange
        const hasActiveFilter = excludeCompleted || !highlightResults
        return (
          <div className="ms-toolbar" style={{ marginBottom: 10 }}>
            <div className="flex items-center gap-2 flex-wrap">
              {venueGroups.length > 0 && hasCourtSchedule && (
                <div className="ms-sort-toggle" style={{ marginBottom: 0 }} role="group" aria-label={t('sortByCourt')}>
                  <button
                    className={`match-schedule__day-tab${sortMode === 'court' ? ' active' : ''}`}
                    aria-pressed={sortMode === 'court'}
                    onClick={() => setSortMode('court')}
                  >
                    {t('sortByCourt')}
                  </button>
                  <button
                    className={`match-schedule__day-tab${sortMode === 'matchNum' ? ' active' : ''}`}
                    aria-pressed={sortMode === 'matchNum'}
                    onClick={() => setSortMode('matchNum')}
                  >
                    {t('sortByMatchNum')}
                  </button>
                </div>
              )}

              {venues.length > 1 && (
                <div className="ms-venue-filter" style={{ marginBottom: 0 }}>
                  <label className="ms-venue-label hidden sm:inline" htmlFor={venueSelectId}>{t('venue')}</label>
                  <select
                    id={venueSelectId}
                    aria-label={t('venue')}
                    className="ms-venue-select"
                    value={activeVenue}
                    onChange={(e) => {
                      setSelectedVenue(e.target.value)
                      track('schedule_venue_filtered', {
                        tournament_id: tournamentId,
                        venue: e.target.value === ALL_VENUES ? 'all' : e.target.value,
                      })
                    }}
                  >
                    <option value={ALL_VENUES}>{t('allVenues')}</option>
                    {venues.map((v) => (
                      <option key={v} value={v}>{v}</option>
                    ))}
                  </select>
                </div>
              )}

              {/* Desktop inline checkboxes (wrapped in plain Tailwind div so custom CSS
                  display rules on .ms-toolbar-toggles don't override hidden on mobile) */}
              {(onHighlightResultsChange || onExcludeCompletedChange) && (
                <div className="hidden sm:flex items-center gap-3 flex-wrap">
                  <div className="ms-toolbar-toggles">
                    {onHighlightResultsChange && (
                      <label className="flex items-center gap-1.5 text-xs text-[var(--fg)] whitespace-nowrap cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={highlightResults}
                          onChange={(e) => onHighlightResultsChange(e.target.checked)}
                          className="accent-yellow-400"
                        />
                        {t('highlight')}
                      </label>
                    )}
                    {onExcludeCompletedChange && (
                      <label className="flex items-center gap-1.5 text-xs text-[var(--fg)] whitespace-nowrap cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={excludeCompleted}
                          onChange={(e) => onExcludeCompletedChange(e.target.checked)}
                          className="accent-yellow-400"
                        />
                        {t('excludeCompleted')}
                      </label>
                    )}
                  </div>
                </div>
              )}
            </div>

            <div className="flex items-center gap-1.5 ml-auto">
              {/* Mobile Filter popover (Highlight + Hide finished) */}
              {hasFilterOptions && (
                <div ref={mobileFiltersRef} className="relative sm:hidden">
                  <button
                    type="button"
                    onClick={() => setMobileFiltersOpen((v) => !v)}
                    aria-expanded={mobileFiltersOpen}
                    aria-haspopup="true"
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--bg)] text-[var(--fg)] text-xs font-semibold whitespace-nowrap"
                  >
                    <span aria-hidden="true">⚙</span>
                    <span>{t('filtersLabel')}</span>
                    {hasActiveFilter && <span className="w-1.5 h-1.5 rounded-full bg-[var(--brand)]" aria-hidden="true" />}
                  </button>
                  {mobileFiltersOpen && (
                    <div
                      role="dialog"
                      aria-label={t('filtersLabel')}
                      className="absolute right-0 top-full mt-1.5 z-[60] w-[200px] rounded-lg border border-[var(--border)] bg-[var(--surface)] text-[var(--fg)] shadow-xl p-3 space-y-2.5"
                    >
                      {onHighlightResultsChange && (
                        <label className="flex items-center gap-2 text-xs text-[var(--fg)] cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={highlightResults}
                            onChange={(e) => onHighlightResultsChange(e.target.checked)}
                            className="accent-yellow-400"
                          />
                          {t('highlight')}
                        </label>
                      )}
                      {onExcludeCompletedChange && (
                        <label className="flex items-center gap-2 text-xs text-[var(--fg)] cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={excludeCompleted}
                            onChange={(e) => onExcludeCompletedChange(e.target.checked)}
                            className="accent-yellow-400"
                          />
                          {t('excludeCompleted')}
                        </label>
                      )}
                    </div>
                  )}
                </div>
              )}
              {tournamentId && <ShareViewButton title={tournamentName} compactOnMobile />}
            </div>
          </div>
        )
      })()}

      {selectedDay !== 'stats' && !loading && (() => {
        const categories = collectScheduleCategories(venueGroups)
        const activeCat = categories.includes(selectedCategory) ? selectedCategory : ''
        const disciplines: string[] = collectScheduleDisciplines(venueGroups)
        const activeDisc = disciplines.includes(selectedDiscipline) ? selectedDiscipline : ''
        const filterActive = playerQuery.trim() !== '' || excludeCompleted || activeCat !== '' || activeDisc !== ''
        let total = 0
        const allFiltered: MatchEntry[] = []
        const rendered = displayGroups.map((group, gi) => {
          const catFiltered = activeCat || activeDisc
            ? group.matches.filter((m) => matchInCategory(m, activeCat) && matchInDiscipline(m, activeDisc))
            : group.matches
          const queryFiltered = playerQuery
            ? catFiltered.filter((m) => matchesQuery(m, playerQuery, playerClubMap))
            : catFiltered
          const filtered = excludeCompleted
            ? queryFiltered.filter((m) => m.winner === null)
            : queryFiltered
          if (filtered.length === 0) return null
          total += filtered.length
          allFiltered.push(...filtered)

          const headerText = group.type === 'court' ? group.court : group.time
          const isCollapsed = collapsedGroups.has(headerText)

          return (
            <div key={gi} className="match-schedule__time-group">
              <button
                type="button"
                className={`match-schedule__time-header match-schedule__time-header--toggle${isCollapsed ? ' is-collapsed' : ''}`}
                aria-expanded={!isCollapsed}
                onClick={() => toggleGroup(headerText)}
              >
                <span className="ms-group-chevron" aria-hidden="true">▾</span>
                <span>{headerText}</span>
                <span className="ms-group-count">{filtered.length}</span>
              </button>
              {!isCollapsed && (
                <div className="ms-list">
                  {filtered.map((m) => {
                    const absMi = group.matches.indexOf(m)
                    return renderMatch(m, gi, absMi, group)
                  })}
                </div>
              )}
            </div>
          )
        })

        const hasVisible = rendered.some((r) => r !== null)
        if (!hasVisible && venueGroups.length > 0 && filterActive) {
          return (
            <div className="p-8 text-center text-gray-400 text-sm">{matchEmptyCopy}</div>
          )
        }
        if (filterActive && hasVisible) {
          const countLabel = t('filterMatchCount').replace('{n}', String(total)).replace('{s}', total === 1 ? '' : 'es')
          // Win/loss only makes sense for an actual search, and only when
          // completed matches aren't hidden (otherwise "won 0, loss 0" misleads).
          const summary =
            playerQuery.trim() !== '' && !excludeCompleted
              ? summarizeSearchResults(allFiltered, playerQuery, playerClubMap)
              : null
          return (
            <>
              <div className="match-schedule__filter-count">
                {playerQuery.trim() !== '' && (
                  <TeamScheduleButton
                    getRows={() => buildTeamSchedule(displayGroups, {
                      matches: (m) => matchesQuery(m, playerQuery, playerClubMap),
                      sideMatches: (team, m) => sideMatchesQuery(team, m, playerQuery, playerClubMap),
                    })}
                    tournamentName={tournamentName ?? ''}
                    teamLabel={teamLabel?.trim() || playerQuery.trim()}
                    dateLabel={scheduleDateLabel(days.find((d) => d.date === selectedDay), selectedDay)}
                  />
                )}
                {countLabel}
                {summary && (
                  <>
                    {', '}
                    <span className="ms-fc-won">{t('filterWonCount').replace('{n}', String(summary.won))}</span>
                    {', '}
                    <span className="ms-fc-lost">{t('filterLossCount').replace('{n}', String(summary.lost))}</span>
                    {', '}
                    <span className="ms-fc-undecided">{t('filterUndecidedCount').replace('{n}', String(summary.unplayed))}</span>
                  </>
                )}
              </div>
              {rendered}
            </>
          )
        }
        return rendered
      })()}
      <JumpToNextButton
        visible={showJumpToNext && targetKey !== null && !isTargetInView}
        onClick={scrollToTarget}
      />
      {courtsideBar && (
        <aside className="ms-courtside-bar" aria-label={t('selectedPlayerShortcut')}>
          <span className="ms-courtside-name" title={playerQuery}>{playerQuery}</span>
          <button type="button" onClick={() => jumpToScheduledMatch(courtsideBar, false)}>
            {t('courtsideNextMatch')}
          </button>
        </aside>
      )}
    </div>
  )
}
