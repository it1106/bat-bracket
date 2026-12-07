'use client'

import { useEffect, useRef, useState } from 'react'
import { useLanguage } from '@/lib/LanguageContext'
import { track } from '@/lib/analytics'
import { useLongPress } from '@/lib/useLongPress'
import { buildFilename, captureStatsImageFile, prewarmFontEmbedCSS, shareFile } from '@/lib/shareMatchAsImage'
import { abbrevRoundL } from '@/lib/i18n'
import { countryDisplayName } from '@/lib/countryCodes'
import { isActive, isMedaled, type RosterStatusMember } from '@/lib/rosterStatus'
import { sortRosterRows, type RosterSort, type RosterSortCol } from '@/lib/rosterSort'
import { filterCountryRostersByGender, type RosterGender } from '@/lib/rosterGender'
import CountryRosterModal from '@/components/CountryRosterModal'
import ClubRosterModal from '@/components/ClubRosterModal'
import CountryMatrixTable from '@/components/CountryMatrixTable'
import EventBreakdownTable from '@/components/EventBreakdownTable'
import type { StatsClubMedalist, StatsClubRoster, StatsCountryRoster, StatsPlayerResult, TournamentStats } from '@/lib/types'

interface Props {
  tournamentId: string
  tournamentName?: string
  onPlayerClick?: (playerId: string) => void
  onClubFilter?: (club: string) => void
}

const fmt = (n: number) => n.toLocaleString('en-US')
const pct = (r: number) => `${Math.round(r * 100)}%`

function formatHours(minutes: number, lang: 'en' | 'th'): string {
  const h = Math.round(minutes / 60)
  return lang === 'th' ? `${h} ชม.` : `${h}h`
}
function formatMinutes(minutes: number, lang: 'en' | 'th'): string {
  return lang === 'th' ? `${Math.round(minutes)} นาที` : `${Math.round(minutes)} min`
}
function formatDuration(minutes: number, lang: 'en' | 'th'): string {
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  if (lang === 'th') {
    if (h > 0) return `${h} ชม. ${m} นาที`
    return `${m} นาที`
  }
  if (h > 0) return `${h}h ${m}m`
  return `${m}m`
}

export default function TournamentStatsPanel({ tournamentId, tournamentName, onPlayerClick, onClubFilter }: Props) {
  const { t, lang } = useLanguage()
  const [stats, setStats] = useState<TournamentStats | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [clubRostersExpanded, setClubRostersExpanded] = useState(false)
  const [clubMedalsExpanded, setClubMedalsExpanded] = useState(false)
  // Medal counting mode. A doubles/mixed win credits two medalists but only one
  // event; per-event (the default) collapses that so the table isn't inflated.
  // Unchecking reverts to the raw per-medalist counts the server computes.
  const [medalsPerEvent, setMedalsPerEvent] = useState(true)
  const [selectedCountry, setSelectedCountry] = useState<StatsCountryRoster | null>(null)
  const [selectedClub, setSelectedClub] = useState<StatsClubRoster | null>(null)
  // Country-roster controls: a gender filter and a sortable-header sort spec.
  const [countryGender, setCountryGender] = useState<RosterGender | 'all'>('all')
  const [countrySort, setCountrySort] = useState<RosterSort | null>(null)
  // Club-roster sort. null keeps the incoming order — clubs arrive ranked by
  // squad size — so the table looks untouched until a header is clicked.
  const [clubSort, setClubSort] = useState<RosterSort | null>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const preparedFileRef = useRef<File | null>(null)

  useEffect(() => {
    prewarmFontEmbedCSS()
  }, [])

  useLongPress(containerRef, {
    targetSelector: '[data-stats-share]',
    holdMs: 1000,
    pressClass: 'stats-share-pressing',
    readyClass: 'stats-share-ready',
    onPressStart: (el) => {
      preparedFileRef.current = null
      if (!tournamentName) return
      const key = el.dataset.statsShare
      if (!key) return
      const filename = buildFilename(tournamentName, `stats-${key}`)
      captureStatsImageFile({ sectionEl: el, tournamentName, filename })
        .then((file) => { preparedFileRef.current = file })
        .catch((err) => { console.warn('captureStatsImageFile failed', err) })
    },
    onFire: (el) => {
      const key = el.dataset.statsShare
      if (!key || !tournamentName) return
      track('stats_section_shared_as_image', {
        tournament_id: tournamentId,
        section: key,
      })
      const file = preparedFileRef.current
      if (!file) return
      shareFile({ file })
    },
  })

  useEffect(() => {
    let cancelled = false
    let timer: ReturnType<typeof setInterval> | null = null

    const load = async (showSpinner: boolean) => {
      if (showSpinner) {
        setLoading(true)
        setError(null)
      }
      try {
        const res = await fetch(`/api/stats?tournament=${encodeURIComponent(tournamentId)}`)
        const data = await res.json()
        if (cancelled) return
        if ('error' in data) {
          if (showSpinner) setError(data.error)
          // Silent on background refresh — keep showing the previous stats.
        } else {
          setStats(data as TournamentStats)
          setError(null)
        }
      } catch {
        if (showSpinner && !cancelled) setError('fetch failed')
      } finally {
        if (showSpinner && !cancelled) setLoading(false)
      }
    }

    // Fire once per (tournamentId, mount). Background polls don't re-track.
    track('tournament_stats_viewed', { tournament_id: tournamentId })

    load(true)
    // Refresh every 30 s so live tournaments tick up as matches finalize.
    // Past tournaments still poll but the server returns a memo-cached
    // result, so the cost is negligible.
    timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      load(false)
    }, 30_000)

    return () => {
      cancelled = true
      if (timer) clearInterval(timer)
    }
  }, [tournamentId])

  if (loading) return (
    <div className="stats-loading">
      <span className="inline-block w-6 h-6 border-2 border-current border-t-transparent rounded-full animate-spin" />
    </div>
  )
  if (error) return <div className="stats-error">{t('statsLoadFailed')}</div>
  if (!stats) return null

  const hasDecided = stats.kpis.decided > 0
  const dramaHasContent = !!(stats.drama.marathon || stats.drama.highestSet || stats.drama.highestScoringMatch || stats.drama.mostCourtTime)
  const dayMax = Math.max(1, ...stats.dailyVolume.map((d) => d.total))
  const playersPct = stats.kpis.players > 0
    ? Math.round((stats.kpis.multiEventPlayers / stats.kpis.players) * 100)
    : 0
  const threeSetterCount = Math.round(stats.kpis.threeSetterRate * stats.kpis.decided)
  const comebackCount = stats.drama.comebackCount
  const comebackRate = stats.kpis.decided > 0 ? comebackCount / stats.kpis.decided : 0
  const defLabel = lang === 'th' ? 'ชนะ' : 'def.'
  // BWF tournaments carry no clubs — medals/rosters fall back to country codes.
  // Mirror the roster heuristic (no clubs, has countries) to label the medal
  // table "Country Medals" and its column "Country" instead of the club terms.
  const isCountryBased =
    (stats.clubRosters ?? []).length === 0 && (stats.countryRosters ?? []).length > 0
  // Medal rows, recounted per the active mode. The "medals" mode counts distinct
  // teams (a doubles pair = 1 medal, but two same-country bronze teams in one
  // event count separately — badminton awards two bronzes per event); the raw
  // mode uses the server's per-medalist counts. Re-sort so the ranking matches
  // the displayed numbers. Falls back to event for pre-`team` cached envelopes.
  const distinctTeams = (ms: StatsClubMedalist[]) =>
    new Set(ms.map((m) => m.team ?? m.event)).size
  const medalRows = !medalsPerEvent
    ? stats.clubMedals
    : stats.clubMedals
        .map((c) => ({
          ...c,
          gold: distinctTeams(c.goldMedalists),
          silver: distinctTeams(c.silverMedalists),
          bronze: distinctTeams(c.bronzeMedalists),
        }))
        .sort((a, b) =>
          b.gold - a.gold || b.silver - a.silver || b.bronze - a.bronze ||
          (a.club < b.club ? -1 : 1),
        )

  return (
    <div className="stats-panel" ref={containerRef}>
      {/* Hero KPIs */}
      <section className="stats-section" data-stats-share="by-numbers">
        <h2>{t('statsSectionByNumbers')}</h2>
        <div className="stats-kpis">
          <div className="stats-kpi"><div className="stats-kpi-num">{fmt(stats.kpis.events)}</div><div className="stats-kpi-lbl">{t('statsKpiEvents')}</div></div>
          {!hasDecided && stats.kpis.draws > 0 && (
            <div className="stats-kpi"><div className="stats-kpi-num">{fmt(stats.kpis.draws)}</div><div className="stats-kpi-lbl">{t('statsKpiDraws')}</div></div>
          )}
          {hasDecided && (
            <div className="stats-kpi"><div className="stats-kpi-num">{fmt(stats.kpis.decided)}</div><div className="stats-kpi-lbl">{t('statsKpiMatches')}</div></div>
          )}
          <div className="stats-kpi"><div className="stats-kpi-num">{fmt(stats.kpis.players)}</div><div className="stats-kpi-lbl">{t('statsKpiPlayers')}</div></div>
          <div className="stats-kpi">
            <div className="stats-kpi-num">
              {fmt(stats.kpis.multiEventPlayers)}
              {stats.kpis.players > 0 && <span className="stats-kpi-sub"> ({playersPct}%)</span>}
            </div>
            <div className="stats-kpi-lbl">{t('statsKpiMultiEvent')}</div>
          </div>
          {hasDecided && (
            <>
              <div className="stats-kpi"><div className="stats-kpi-num">{formatHours(stats.kpis.courtMinutes, lang)}</div><div className="stats-kpi-lbl">{t('statsKpiCourtTime')}</div></div>
              <div className="stats-kpi"><div className="stats-kpi-num">{formatMinutes(stats.kpis.avgMatchMinutes, lang)}</div><div className="stats-kpi-lbl">{t('statsKpiAvgMatch')}</div></div>
              <div className="stats-kpi">
                <div className="stats-kpi-num">
                  {fmt(threeSetterCount)}
                  <span className="stats-kpi-sub"> ({pct(stats.kpis.threeSetterRate)})</span>
                </div>
                <div className="stats-kpi-lbl">{t('statsKpiThreeSetters')}</div>
              </div>
              <div className="stats-kpi">
                <div className="stats-kpi-num">
                  {fmt(comebackCount)}
                  <span className="stats-kpi-sub"> ({pct(comebackRate)})</span>
                </div>
                <div className="stats-kpi-lbl">{t('statsKpiComebacks')}</div>
              </div>
            </>
          )}
        </div>
      </section>

      {/* Defending champions */}
      {stats.defendingChampion && stats.defendingChampion.length > 0 && (
        <section className="stats-section" data-stats-share="defending">
          <h2>{t('statsSectionDefendingChampions')}</h2>
          {stats.defendingChampion.map((d) => (
            <div className="stats-defending-card" key={d.event}>
              <div className="stats-defending-event">{d.event}</div>
              <div className="stats-defending-name">{d.players.join(' / ')}</div>
              {d.club && <div className="stats-defending-club">{d.club}</div>}
              <div className="stats-defending-prior">{d.priorEditionLabel}</div>
            </div>
          ))}
        </section>
      )}

      {/* Drama */}
      {dramaHasContent && (
      <section className="stats-section" data-stats-share="drama">
        <h2>{t('statsSectionDrama')}</h2>

        {stats.drama.marathon && stats.drama.marathon.durationMinutes !== undefined && (
          <DramaCard
            badge={`★ ${t('statsMarathonBadge')} — ${formatDuration(stats.drama.marathon.durationMinutes, lang)}`}
            where={`${stats.drama.marathon.draw} · ${stats.drama.marathon.round}`}
            ref_={stats.drama.marathon}
            defLabel={defLabel}
          />
        )}

        {stats.drama.highestSet && (() => {
          const s = stats.drama.highestSet.scores[stats.drama.highestSet.setIndex]
          return (
            <DramaCard
              badge={`★ ${t('statsHighestSetBadge')} — ${s.t1}–${s.t2}`}
              where={`${stats.drama.highestSet.draw} · ${stats.drama.highestSet.round}`}
              ref_={stats.drama.highestSet}
              defLabel={defLabel}
            />
          )
        })()}

        {stats.drama.highestScoringMatch && (() => {
          const total = stats.drama.highestScoringMatch.scores.reduce((acc, s) => acc + s.t1 + s.t2, 0)
          return (
            <DramaCard
              badge={`★ ${t('statsHighestScoringBadge')} — ${total}`}
              where={`${stats.drama.highestScoringMatch.draw} · ${stats.drama.highestScoringMatch.round}`}
              ref_={stats.drama.highestScoringMatch}
              defLabel={defLabel}
            />
          )
        })()}

        {stats.drama.mostCourtTime && (
          <div className="stats-drama">
            <div className="stats-drama-head">
              <span className="stats-drama-badge">★ {t('statsMostCourtTimeBadge')} — {formatDuration(stats.drama.mostCourtTime.minutes, lang)}</span>
              <span className="stats-drama-where">{stats.drama.mostCourtTime.events.join(' + ')} · {stats.drama.mostCourtTime.matches}</span>
            </div>
            <div className="stats-drama-teams">
              {stats.drama.mostCourtTime.name}
              {stats.drama.mostCourtTime.seed && <span className="stats-seed"> {stats.drama.mostCourtTime.seed}</span>}
            </div>
          </div>
        )}
      </section>
      )}

      {/* Club Medals */}
      {stats.clubMedals.length > 0 && (
        <section className="stats-section" data-stats-share="club-medals">
          <h2>{t(isCountryBased ? 'statsSectionCountryMedals' : 'statsSectionClubMedals')}</h2>
          <div className="stats-matrix-agesel">
            <label className="stats-medals-toggle">
              <input
                type="checkbox"
                checked={medalsPerEvent}
                onChange={(e) => setMedalsPerEvent(e.target.checked)}
              />
              {' '}{t('statsMedalsPerEvent')}
            </label>
          </div>
          <table className="stats-table">
            <thead><tr><th></th><th>{t(isCountryBased ? 'statsColCountry' : 'statsColClub')}</th><th className="stats-num">🥇</th><th className="stats-num">🥈</th><th className="stats-num">🥉</th></tr></thead>
            <tbody>
              {(clubMedalsExpanded ? medalRows : medalRows.slice(0, 10)).map((c, i) => (
                <tr key={c.club}>
                  <td className="stats-rank">{i + 1}</td>
                  <td>
                    {onClubFilter ? (
                      <button
                        type="button"
                        className="stats-country-link"
                        title={t('filterByClub')}
                        onClick={() => onClubFilter(c.club)}
                      >
                        {c.club}
                      </button>
                    ) : c.club}
                  </td>
                  <td className="stats-num">
                    <MedalCell count={c.gold} medalists={c.goldMedalists} bold />
                  </td>
                  <td className="stats-num">
                    <MedalCell count={c.silver} medalists={c.silverMedalists} />
                  </td>
                  <td className="stats-num">
                    <MedalCell count={c.bronze} medalists={c.bronzeMedalists} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {medalRows.length > 10 && (
            <button
              type="button"
              className="stats-show-toggle"
              onClick={() => setClubMedalsExpanded((v) => !v)}
            >
              {clubMedalsExpanded
                ? t('statsShowLess')
                : `${t('statsShowAll')} (${medalRows.length})`}
            </button>
          )}
        </section>
      )}

      {/* Top players */}
      {stats.topPlayers.length > 0 && (
      <section className="stats-section" data-stats-share="top-players">
        <h2>{t('statsSectionTopPlayers')}</h2>
        <table className="stats-table">
          <thead><tr><th></th><th>{t('statsColPlayer')}</th><th className="stats-club-d">{t('statsColClub')}</th><th className="stats-num">{t('statsColWL')}</th></tr></thead>
          <tbody>
            {stats.topPlayers.map((p, i) => (
              <tr key={p.playerId}>
                <td className="stats-rank">{i + 1}</td>
                <td>
                  {onPlayerClick && p.playerId ? (
                    <button
                      type="button"
                      className="stats-country-link"
                      onClick={() => onPlayerClick(p.playerId)}
                    >
                      {p.name}
                    </button>
                  ) : p.name}
                  {p.seed && <span className="stats-seed"> {p.seed}</span>}
                  {p.club && (
                    <div className="stats-club-m">
                      {onClubFilter ? (
                        <button
                          type="button"
                          className="stats-country-link"
                          title={t('filterByClub')}
                          onClick={() => onClubFilter(p.club)}
                        >
                          {p.club}
                        </button>
                      ) : p.club}
                    </div>
                  )}
                </td>
                <td className="stats-club-d">
                  {p.club && onClubFilter ? (
                    <button
                      type="button"
                      className="stats-country-link"
                      title={t('filterByClub')}
                      onClick={() => onClubFilter(p.club)}
                    >
                      {p.club}
                    </button>
                  ) : p.club}
                </td>
                <td className="stats-num stats-wl">
                  <WLCell wins={p.wins} losses={p.losses} results={p.results} lang={lang} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      )}

      {/* Multi-Gold */}
      {stats.multiGoldPlayers.length > 0 && (
        <section className="stats-section" data-stats-share="multi-gold">
          <h2>{t('statsSectionMultiGold')}</h2>
          <table className="stats-table">
            <thead><tr><th className="stats-num">🥇</th><th>{t('statsColPlayer')}</th><th className="stats-club-d">{t('statsColClub')}</th><th>{t('statsColEvents')}</th></tr></thead>
            <tbody>
              {stats.multiGoldPlayers.map((p) => (
                <tr key={p.playerId}>
                  <td className="stats-num"><b>{p.events.length}</b></td>
                  <td>
                    {onPlayerClick && p.playerId ? (
                      <button
                        type="button"
                        className="stats-country-link"
                        onClick={() => onPlayerClick(p.playerId)}
                      >
                        {p.name}
                      </button>
                    ) : p.name}
                    {p.club && (
                      <div className="stats-club-m">
                        {onClubFilter ? (
                          <button
                            type="button"
                            className="stats-country-link"
                            title={t('filterByClub')}
                            onClick={() => onClubFilter(p.club)}
                          >
                            {p.club}
                          </button>
                        ) : p.club}
                      </div>
                    )}
                  </td>
                  <td className="stats-club-d">
                    {p.club && onClubFilter ? (
                      <button
                        type="button"
                        className="stats-country-link"
                        title={t('filterByClub')}
                        onClick={() => onClubFilter(p.club)}
                      >
                        {p.club}
                      </button>
                    ) : p.club}
                  </td>
                  <td>{p.events.join(' + ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {/* Events */}
      <section className="stats-section">
        <h2>{t('statsSectionEvents')}</h2>
        <table className="stats-table stats-event-list">
          <thead><tr>
            <th>{t('statsSectionEvents')}</th>
            <th className="stats-num">{t('statsColPlayers')}</th>
            <th className="stats-num">{t('statsColMatches')}</th>
            <th className="stats-num">{t('statsCol3Set')}</th>
            <th className="stats-num">{t('statsColAvg')}</th>
            <th>{hasDecided ? t('statsColWinner') : t('statsColTopSeed')}</th>
          </tr></thead>
          <tbody>
            {stats.events.map((e) => (
              <tr key={e.name}>
                <td className="stats-evname">{e.name}</td>
                <td className="stats-num">{fmt(e.players ?? e.entries ?? 0)}</td>
                <td className="stats-num">{e.decided === 0 ? '—' : e.matches}</td>
                <td className="stats-num">{e.decided === 0 ? '—' : pct(e.threeSetters / e.decided)}</td>
                <td className="stats-num">{e.decided === 0 ? '—' : formatMinutes(e.avgMinutes, lang)}</td>
                <td className="stats-winner-cell">
                  {e.winner.length > 0 ? (
                    <>
                      {e.winner.join(' / ')}
                      {e.winnerSeed && <span className="stats-seed"> {e.winnerSeed}</span>}
                    </>
                  ) : e.topSeed ? (
                    <>
                      {e.topSeed.players.join(' / ')}
                      {e.topSeed.club && <div className="stats-club-m">{e.topSeed.club}</div>}
                    </>
                  ) : '—'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {/* Club / Team rosters */}
      {(stats.clubRosters ?? []).length > 0 && (() => {
        // Sort before the top-10 slice, so the collapsed table shows the top
        // ten *of the chosen sort* rather than the top ten by squad size
        // re-ordered among themselves.
        const sortedClubs = sortRosterRows(stats.clubRosters ?? [], (c) => c.club, clubSort)
        const onClubSort = (col: RosterSortCol) => setClubSort((prev) => nextRosterSort(prev, col))
        return (
        <section className="stats-section">
          <h2>{t('statsSectionClubRosters')}</h2>
          <table className="stats-table">
            <thead><tr>
              <th></th>
              <th>{t('statsColClub')}</th>
              <SortableTh col="players" label={t('statsColPlayers')} sort={clubSort} onSort={onClubSort} num />
              <SortableTh col="active" label={t('statsColActive')} sort={clubSort} onSort={onClubSort} num />
              <SortableTh col="medaled" label={t('statsColMedaled')} sort={clubSort} onSort={onClubSort} num />
            </tr></thead>
            <tbody>
              {(clubRostersExpanded ? sortedClubs : sortedClubs.slice(0, 10)).map((c, i) => (
                <tr key={c.club}>
                  <td className="stats-rank">{i + 1}</td>
                  <td>
                    <button type="button" className="stats-country-link" onClick={() => setSelectedClub(c)}>
                      {c.club}
                    </button>
                  </td>
                  <td className="stats-num"><RosterCell count={c.players} members={c.members} /></td>
                  <RosterStatusCells roster={c.roster} />
                </tr>
              ))}
            </tbody>
          </table>
          {(stats.clubRosters ?? []).length > 10 && (
            <button
              type="button"
              className="stats-show-toggle"
              onClick={() => setClubRostersExpanded((v) => !v)}
            >
              {clubRostersExpanded
                ? t('statsShowLess')
                : `${t('statsShowAll')} (${(stats.clubRosters ?? []).length})`}
            </button>
          )}
        </section>
        )
      })()}

      {/* Country rosters (BWF: no clubs, players grouped by country code) */}
      {(stats.clubRosters ?? []).length === 0 && (stats.countryRosters ?? []).length > 0 && (() => {
        const filtered = filterCountryRostersByGender(stats.countryRosters ?? [], countryGender)
        const sorted = sortRosterRows(filtered, (c) => c.country, countrySort)
        const onCountrySort = (col: RosterSortCol) => setCountrySort((prev) => nextRosterSort(prev, col))
        // The Active header is special: first it sorts by active count (number
        // of players), then a click switches to sorting by active % — both
        // highest→lowest. Clicking again cycles back to count.
        const activeMode = countrySort?.col === 'active' ? 'count'
          : countrySort?.col === 'activePct' ? 'pct' : null
        const toggleActive = () =>
          setCountrySort({ col: activeMode === 'count' ? 'activePct' : 'active', dir: 'desc' })
        // The Medaled header mirrors Active: sort by medaled count, then by
        // medaled % on the next click, cycling back to count.
        const medaledMode = countrySort?.col === 'medaled' ? 'count'
          : countrySort?.col === 'medaledPct' ? 'pct' : null
        const toggleMedaled = () =>
          setCountrySort({ col: medaledMode === 'count' ? 'medaledPct' : 'medaled', dir: 'desc' })
        return (
        <section className="stats-section">
          <h2>{t('statsSectionCountryRosters')}</h2>
          <div className="stats-matrix-agesel">
            <label>
              {t('statsCountryMatrixGenderLabel')}{' '}
              <select value={countryGender} onChange={(e) => setCountryGender(e.target.value as RosterGender | 'all')}>
                <option value="all">{t('statsCountryMatrixAllGenders')}</option>
                <option value="male">{t('statsCountryMatrixMale')}</option>
                <option value="female">{t('statsCountryMatrixFemale')}</option>
              </select>
            </label>
          </div>
          <table className="stats-table">
            <thead><tr>
              <th></th>
              <SortableTh col="name" label={t('statsColCountry')} sort={countrySort} onSort={onCountrySort} />
              <SortableTh col="players" label={t('statsColPlayers')} sort={countrySort} onSort={onCountrySort} num />
              <th
                className="stats-th-sort stats-num"
                aria-sort={activeMode ? 'descending' : 'none'}
                onClick={toggleActive}
              >
                {t('statsColActive')}{activeMode === 'count' ? ' ▼' : activeMode === 'pct' ? ' %▼' : ''}
              </th>
              <th
                className="stats-th-sort stats-num"
                aria-sort={medaledMode ? 'descending' : 'none'}
                onClick={toggleMedaled}
              >
                {t('statsColMedaled')}{medaledMode === 'count' ? ' ▼' : medaledMode === 'pct' ? ' %▼' : ''}
              </th>
            </tr></thead>
            <tbody>
              {sorted.map((c, i) => {
                const display = countryDisplayName(c.country)
                const label = display && display.toLowerCase() !== c.country.toLowerCase()
                  ? `${display} (${c.country})`
                  : c.country
                return (
                  <tr key={c.country}>
                    <td className="stats-rank">{i + 1}</td>
                    <td>
                      <button type="button" className="stats-country-link" onClick={() => setSelectedCountry(c)}>
                        {label}
                      </button>
                    </td>
                    <td className="stats-num"><RosterCell count={c.players} members={c.members} /></td>
                    <RosterStatusCells roster={c.roster} showActivePct showMedaledPct />
                  </tr>
                )
              })}
            </tbody>
          </table>
        </section>
        )
      })()}

      {/* Country head-to-head matrix (BWF: row-vs-column win/loss grid) */}
      {stats.countryMatrix && stats.countryMatrix.countries.length >= 2 && (
        <section className="stats-section">
          <h2>{t('statsSectionCountryMatrix')}</h2>
          <div className="stats-matrix-hint">
            {t('statsCountryMatrixHint')}
            {' · '}
            <a
              className="stats-matrix-fulllink"
              href={`/country-matrix/${encodeURIComponent(tournamentId)}${tournamentName ? `?name=${encodeURIComponent(tournamentName)}` : ''}`}
              target="_blank"
              rel="noopener noreferrer"
            >
              {t('statsCountryMatrixOpenFull')} ↗
            </a>
          </div>
          <CountryMatrixTable matrix={stats.countryMatrix} />
        </section>
      )}

      {/* Event Breakdown (BWF: teams by knockout round, per country) */}
      {isCountryBased && stats.eventBreakdown && stats.eventBreakdown.events.length > 0 && (
        <section className="stats-section">
          <h2>{t('statsSectionEventBreakdown')}</h2>
          <EventBreakdownTable data={stats.eventBreakdown} />
        </section>
      )}

      {/* Schedule preview */}
      {stats.schedulePreview && (
        <section className="stats-section" data-stats-share="schedule-preview">
          <h2>{t('statsSectionSchedulePreview')} · {stats.schedulePreview.firstDayLabel}</h2>
          <div className="stats-schedule-sub">
            {stats.schedulePreview.matchCount} {lang === 'th' ? 'แมตช์' : 'matches'}
             ·  {stats.schedulePreview.courts} {lang === 'th' ? 'สนาม' : 'courts'}
            {stats.schedulePreview.opensAt && <>  ·  {t('statsScheduleOpensAt')} {stats.schedulePreview.opensAt}</>}
          </div>
          <div className="stats-schedule-grid">
            {stats.schedulePreview.openingDayByCourt.map((c) => (
              <div className="stats-schedule-court" key={c.court}>
                <div className="stats-schedule-court-name">{c.court}</div>
                {c.matches.map((m, i) => (
                  <div className="stats-schedule-match" key={`${m.time}-${i}`}>
                    <span className="stats-schedule-time">{m.time}</span>
                    <span className="stats-schedule-evt"> {m.event} · {m.round}</span>
                    <div className="stats-schedule-teams">{m.team1.join(' / ')} <span className="stats-schedule-vs">vs</span> {m.team2.join(' / ')}</div>
                  </div>
                ))}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Matches per day */}
      {stats.dailyVolume.length > 0 && (
      <section className="stats-section">
        <h2>{t('statsSectionMatchesPerDay')}</h2>
        {stats.dailyVolume.map((d) => (
          <div className="stats-bar-row" key={d.date}>
            <span className="stats-bar-label">{d.label}</span>
            <div className="stats-bar-track"><div className="stats-bar-fill" style={{ width: `${(d.total / dayMax) * 100}%` }} /></div>
            <span className="stats-bar-val">
              {fmt(d.total)}
              <span className="stats-bar-secondary">{formatHours(d.minutes, lang)}</span>
            </span>
          </div>
        ))}
      </section>
      )}

      {/* Integrity */}
      {hasDecided && (
      <section className="stats-section">
        <h2>{t('statsSectionIntegrity')}</h2>
        <div className="stats-grid-2">
          <div className="stats-integrity-col">
            <div>{lang === 'th' ? 'ถอนตัว' : 'W.O.'}: <b>{stats.kpis.walkovers}</b> · {lang === 'th' ? 'รีไทร์' : 'Retired'}: <b>{stats.kpis.retired}</b></div>
            {stats.integrity.walkoverByEvent.slice(0, 4).map((w) => (
              <div key={w.event}>{w.event}: {w.walkovers} · {pct(w.rate)}</div>
            ))}
          </div>
          <div className="stats-integrity-col">
            <div>{t('statsCol3Set')}:</div>
            {stats.integrity.threeSetterByEvent.slice(0, 4).map((s) => (
              <div key={s.event}>{s.event}: {pct(s.rate)} ({s.sample})</div>
            ))}
          </div>
        </div>
      </section>
      )}

      {!hasDecided && (
        <div className="stats-prematch-footer">{t('statsPreMatchFooter')}</div>
      )}

      <CountryRosterModal roster={selectedCountry} onClose={() => setSelectedCountry(null)} />
      <ClubRosterModal roster={selectedClub} onClose={() => setSelectedClub(null)} tournamentId={tournamentId} />
    </div>
  )
}

interface DramaCardProps {
  badge: string
  where: string
  ref_: { team1: string[]; team2: string[]; winnerSide: 1 | 2; scores: Array<{ t1: number; t2: number }> }
  defLabel: string
}

// Belt-and-suspenders strip — server already removes [N] via extractSeed,
// but a stale v3 envelope or a non-numeric marker like [Q]/[WC] could still
// slip through to the popover.
const stripSeedSuffix = (name: string): string => name.replace(/\s*\[[^\]]*\]\s*$/, '').trim()

// A roster member as the status columns need it: the per-event status that
// isActive/isMedaled read, plus the name to list in the hover popover.
type NamedRosterMember = RosterStatusMember & { name: string }

/** A clickable column header that sorts the table it heads. `sort` is the
 *  table's current spec, so the header knows whether the arrow is its own. */
function SortableTh({
  col, label, sort, onSort, num = false,
}: {
  col: RosterSortCol
  label: string
  sort: RosterSort | null
  onSort: (col: RosterSortCol) => void
  num?: boolean
}) {
  const mine = sort?.col === col
  return (
    <th
      className={`stats-th-sort${num ? ' stats-num' : ''}`}
      aria-sort={mine ? (sort!.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
      onClick={() => onSort(col)}
    >
      {label}{mine ? (sort!.dir === 'asc' ? ' ▲' : ' ▼') : ''}
    </th>
  )
}

/** Clicking a new column starts it at its most useful end — counts biggest
 *  first, names A-Z; clicking the column again flips it. */
export function nextRosterSort(prev: RosterSort | null, col: RosterSortCol): RosterSort {
  if (prev?.col === col) return { col, dir: prev.dir === 'asc' ? 'desc' : 'asc' }
  return { col, dir: col === 'name' ? 'asc' : 'desc' }
}

// The Active and Medaled counts for a club/country row, derived from its roster
// members' per-event status. Each count hovers to the names behind it, the same
// way the Players count does — a bare number says how many are still in, not
// who. Renders '—' when the roster (per-player status) is unavailable — e.g.
// stats blobs cached before status tracking existed.
function RosterStatusCells({
  roster,
  showActivePct = false,
  showMedaledPct = false,
}: {
  roster?: NamedRosterMember[]
  showActivePct?: boolean
  showMedaledPct?: boolean
}) {
  if (!roster) {
    return (<><td className="stats-num">—</td><td className="stats-num">—</td></>)
  }
  const activeNames = roster.filter(isActive).map((m) => m.name)
  const medaledNames = roster.filter(isMedaled).map((m) => m.name)
  // Country rosters append the active/medaled share (count / roster size), so a
  // small contingent that's mostly still in (or mostly medaled) reads
  // differently from a large one. Guard an empty roster against dividing by zero.
  const label = (n: number, withPct: boolean): string =>
    withPct && roster.length > 0 ? `${fmt(n)} (${pct(n / roster.length)})` : fmt(n)
  return (
    <>
      <td className="stats-num">
        <RosterHoverCell label={label(activeNames.length, showActivePct)} names={activeNames} />
      </td>
      <td className="stats-num">
        <RosterHoverCell label={label(medaledNames.length, showMedaledPct)} names={medaledNames} />
      </td>
    </>
  )
}

function RosterCell({ count, members }: { count: number; members?: string[] }) {
  return <RosterHoverCell label={fmt(count)} names={members} />
}

// A count that hovers to the player names behind it (sorted upstream, scrolls
// when long). Mirrors MedalCell's keyboard affordances: tabIndex +
// focus-within for non-mouse. Falls back to the bare label when there is
// nobody to list, so an empty popover never opens.
function RosterHoverCell({ label, names }: { label: string; names?: string[] }) {
  if (!names || names.length === 0) return <>{label}</>
  return (
    <span className="stats-roster-cell" tabIndex={0}>
      {label}
      <span className="stats-roster-tip" role="tooltip">
        {names.map((name, i) => (
          <span className="stats-roster-tip-row" key={`${i}-${name}`}>{name}</span>
        ))}
      </span>
    </span>
  )
}

function MedalCell({
  count,
  medalists,
  bold = false,
}: {
  count: number
  medalists?: StatsClubMedalist[]
  bold?: boolean
}) {
  const num = bold ? <b>{count}</b> : <>{count}</>
  if (count === 0 || !medalists || medalists.length === 0) return num
  return (
    <span className="stats-medal-cell" tabIndex={0}>
      {num}
      <span className="stats-medal-tip" role="tooltip">
        {medalists.map((m, i) => (
          <span className="stats-medal-tip-row" key={`${m.playerId}-${m.event}-${i}`}>
            <span className="stats-medal-tip-name">{stripSeedSuffix(m.name)}</span>
            <span className="stats-medal-tip-event">{m.event}</span>
          </span>
        ))}
      </span>
    </span>
  )
}

function WLCell({
  wins,
  losses,
  results,
  lang,
}: {
  wins: number
  losses: number
  results?: StatsPlayerResult[]
  lang: 'en' | 'th'
}) {
  const cell = <><b>{wins}</b>–<i>{losses}</i></>
  if (!results || results.length === 0) return cell
  return (
    <span className="stats-wl-cell" tabIndex={0}>
      {cell}
      <span className="stats-wl-tip" role="tooltip">
        {results.map((r, i) => (
          <span className="stats-wl-tip-row" key={i}>
            <span className="stats-wl-tip-head">
              <span className="stats-wl-tip-where">{r.event} · {abbrevRoundL(r.round, lang)}</span>
              <span className={`stats-wl-tip-res ${r.won ? 'is-win' : 'is-loss'}`}>{r.won ? 'W' : 'L'}</span>
            </span>
            <span className="stats-wl-tip-opp">
              {r.opponent.join(' / ')}{r.retired ? ' (ret.)' : ''}
            </span>
            <span className="stats-wl-tip-score">{r.scores.map((s) => `${s.t1}–${s.t2}`).join(', ')}</span>
          </span>
        ))}
      </span>
    </span>
  )
}

function DramaCard({ badge, where, ref_, defLabel }: DramaCardProps) {
  const winner = ref_.winnerSide === 1 ? ref_.team1 : ref_.team2
  const loser = ref_.winnerSide === 1 ? ref_.team2 : ref_.team1
  return (
    <div className="stats-drama">
      <div className="stats-drama-head">
        <span className="stats-drama-badge">{badge}</span>
        <span className="stats-drama-where">{where}</span>
      </div>
      <div className="stats-drama-teams">
        {winner.join(' / ')} {defLabel} {loser.join(' / ')}
      </div>
      <div className="stats-drama-score">
        {ref_.scores.map((s) => `${s.t1}–${s.t2}`).join(', ')}
      </div>
    </div>
  )
}
