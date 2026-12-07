'use client'
import React, { useState, useEffect, useRef } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useLanguage } from '@/lib/LanguageContext'
import { track } from '@/lib/analytics'
import { weekKeyFromPublishDate } from '@/lib/ranking/player-view'
import { getRankingConfig } from '@/lib/ranking/config'
import PointsTableReference from './PointsTableReference'
import SubpageHeader from './SubpageHeader'
import { formatPublishDate } from '@/lib/upcoming-match'
import type { Leaderboards, LeaderboardCategory, ProviderTag } from '@/lib/types'
import type { TKey } from '@/lib/i18n'

interface SearchHit { slug: string; name: string; club: string; provider: ProviderTag }

function renderRankDelta(rank: number, previousRank: number | undefined): React.ReactElement | null {
  if (previousRank === undefined) {
    return <span className="lb-rk-delta-new">NEW</span>
  }
  if (previousRank === rank) {
    return <span className="lb-rk-delta-same" aria-label="unchanged">—</span>
  }
  if (previousRank > rank) {
    return <span className="lb-rk-delta-up">▲{previousRank - rank}</span>
  }
  return <span className="lb-rk-delta-down">▼{rank - previousRank}</span>
}

// Next Ranking (beta) — U15 + U17 boards. Mirrors the /api/ranking/projected
// payload (declared locally to keep this client component off server modules).
interface ProjectedEntryRow {
  slug: string; name: string;
  // Present on doubles/mixed boards, which rank pairings: one player holds
  // several pairings, so slug alone is neither the row's identity nor a key.
  partnerName?: string;
  officialRank: number; officialPoints: number;
  projectedRank: number; projectedPoints: number; delta: number;
}
type ProjectedBoardResponse =
  | { ready: true; publishDate: string; event: string; entries: ProjectedEntryRow[] }
  | { ready: false; have: number; total: number };

// The ranking boards the projection covers, mapping each leaderboard board id
// to its ranking event code (kept in sync with lib/ranking/u15-cohort's
// PROJECTED_BOARDS / `projected` flag). No entry here means no "Next Ranking
// (beta)" checkbox on the board.
const PROJECTED_BOARDS: Record<string, string> = {
  'ranking-u15_ms': 'U15_MS',
  'ranking-u15_ws': 'U15_WS',
  'ranking-u15_md': 'U15_MD',
  'ranking-u15_wd': 'U15_WD',
  'ranking-u15_mxd': 'U15_MXD',
  'ranking-u17_ms': 'U17_MS',
  'ranking-u17_ws': 'U17_WS',
  'ranking-u17_md': 'U17_MD',
  'ranking-u17_wd': 'U17_WD',
  'ranking-u17_mxd': 'U17_MXD',
};
// Project over the full 50-player cohort (so a player ranked >30 who surges can
// still appear), but display only the top 30 projected — matching the official
// ranking board's depth.
const PROJECTED_DISPLAY_LIMIT = 30;

// Winners board ids are `winners-<year>-<event-slug>` (built in
// lib/playerIndex.ts). The year is read back off the id so the view needs no
// second source of truth for which years the data covers.
const WINNERS_BOARD_RE = /^winners-(\d{4})-/

function winnersYearOf(boardId: string): string | null {
  return WINNERS_BOARD_RE.exec(boardId)?.[1] ?? null
}

interface Props {
  leaderboards: Leaderboards[];
  rankingPublishDates?: Partial<Record<ProviderTag, string>>;
  rankingIds?: Partial<Record<ProviderTag, string>>;
  /** Provider tab to open on first render (from a `?provider=` deep link,
   *  e.g. the ranking-update alert). Ignored if that provider has no boards. */
  initialProvider?: ProviderTag;
  /** SSR readiness of the projection cohort (BAT only). Undefined when
   *  not computed. */
  projectedReady?: { ready: boolean; have: number; total: number };
}

// Tab order matters: first entry is the default active tab when none is
// explicitly selected (also the fallback when the requested category has
// no boards on the current provider — see effectiveActive below).
const CATEGORIES: Array<{ id: LeaderboardCategory; key: TKey }> = [
  { id: 'ranking', key: 'lbRanking' },
  { id: 'winners', key: 'lbWinners' },
  { id: 'headline', key: 'lbHeadline' },
  { id: 'discipline', key: 'lbDiscipline' },
  { id: 'character', key: 'lbCharacter' },
  { id: 'activity', key: 'lbActivity' },
]

type ActiveTab = LeaderboardCategory | 'points'

const PROVIDER_LABELS: Record<ProviderTag, string> = {
  bat: 'BAT',
  bwf: 'BWF Asia Jr.',
  combined: 'BAT+BWF',
}

// Build the upstream "Overview" URL for a given week from the weekly
// publication id (`id=<rankingId>`), which resolves on both hosts. BAT now
// publishes two series (Open + Junior); this links the primary (Open) one —
// the upstream page's own nav reaches the other.
function rankingOverviewHref(provider: 'bat' | 'bwf', rankingId: string): string {
  const base = provider === 'bat'
    ? 'https://bat.tournamentsoftware.com/ranking/ranking.aspx'
    : 'https://www.tournamentsoftware.com/ranking/ranking.aspx'
  return `${base}?id=${rankingId}`
}

export default function LeaderboardsView({ leaderboards, rankingPublishDates, rankingIds, initialProvider, projectedReady }: Props) {
  const { lang, t } = useLanguage()
  const router = useRouter()
  const defaultProvider =
    initialProvider && leaderboards.some((l) => l.provider === initialProvider)
      ? initialProvider
      : leaderboards[0]?.provider ?? 'bat'
  const [activeProvider, setActiveProvider] = useState<ProviderTag>(defaultProvider)
  const [active, setActive] = useState<ActiveTab>('ranking')
  const activeRankingPublishDate = rankingPublishDates?.[activeProvider]
  const rankingWeekKey = activeRankingPublishDate && (activeProvider === 'bat' || activeProvider === 'bwf')
    ? weekKeyFromPublishDate(activeRankingPublishDate, getRankingConfig(activeProvider).dateFormat)
    : null
  const [openHelp, setOpenHelp] = useState<string | null>(null)
  // Which year the Winners tab is showing. Null until the user picks one, so
  // the newest year in the data stays the default even as the data moves on.
  const [winnersYear, setWinnersYear] = useState<string | null>(null)
  // Set of board IDs the user has expanded to see beyond the top 10.
  // Per-board state (not global) so expanding "U23 Men's singles" doesn't
  // also blow open every other board.
  const [expandedBoards, setExpandedBoards] = useState<Set<string>>(new Set())
  // Next Ranking (beta) — per board. Each board toggles independently and
  // fetches its own projection once; the shared SSR `projectedReady` flag gates
  // every board's checkbox enabled state. Keyed by leaderboard board id.
  const [projectedOn, setProjectedOn] = useState<Set<string>>(new Set())
  const [projectedData, setProjectedData] = useState<Record<string, ProjectedBoardResponse>>({})
  const [projectedLoading, setProjectedLoading] = useState<Set<string>>(new Set())
  const toggleProjected = async (boardId: string, on: boolean) => {
    setProjectedOn((prev) => {
      const next = new Set(prev)
      if (on) next.add(boardId); else next.delete(boardId)
      return next
    })
    if (on && !projectedData[boardId]) {
      setProjectedLoading((prev) => new Set(prev).add(boardId))
      try {
        const r = await fetch(`/api/ranking/projected?provider=bat&event=${PROJECTED_BOARDS[boardId]}`)
        const j = (await r.json()) as ProjectedBoardResponse
        if (j.ready) setProjectedData((prev) => ({ ...prev, [boardId]: j }))
      } finally {
        setProjectedLoading((prev) => { const next = new Set(prev); next.delete(boardId); return next })
      }
    }
  }
  const helpRef = useRef<HTMLSpanElement | null>(null)
  const didMountRef = useRef(false)

  const BOARD_COLLAPSED_LIMIT = 10
  const toggleBoardExpansion = (id: string) => {
    setExpandedBoards((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id); else next.add(id)
      return next
    })
  }

  // Player search
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<SearchHit[]>([])
  const [searchOpen, setSearchOpen] = useState(false)
  const searchRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const q = query.trim()
    if (q.length < 1) { setHits([]); return }
    const ctrl = new AbortController()
    const timer = setTimeout(() => {
      fetch(`/api/players/search?provider=${activeProvider}&q=${encodeURIComponent(q)}`, { signal: ctrl.signal })
        .then(r => r.json())
        .then(d => { setHits(d.hits ?? []); setSearchOpen(true) })
        .catch(() => { /* aborted or failed */ })
    }, 200)
    return () => { clearTimeout(timer); ctrl.abort() }
  }, [query, activeProvider])

  // Reset search when switching provider tab.
  useEffect(() => { setQuery(''); setHits([]); setSearchOpen(false) }, [activeProvider])

  // Close results dropdown when tapping elsewhere.
  useEffect(() => {
    if (!searchOpen) return
    const onDown = (e: MouseEvent | TouchEvent) => {
      if (searchRef.current && !searchRef.current.contains(e.target as Node)) setSearchOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('touchstart', onDown)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('touchstart', onDown)
    }
  }, [searchOpen])

  // Switching tabs (esp. away from Ranking with 34 boards) leaves the viewport
  // scrolled into dead space below the new, shorter grid.
  // Switching the winners year swaps the whole grid for a shorter or taller
  // one, same as switching tabs, so it needs the same scroll reset.
  useEffect(() => {
    if (!didMountRef.current) { didMountRef.current = true; return }
    window.scrollTo(0, 0)
  }, [active, winnersYear])

  // Fire-once page-view event. Runs on mount only — provider/tab changes
  // are intentionally not tracked here; if we want those they're separate
  // events on the same surface.
  const trackedViewRef = useRef(false)
  useEffect(() => {
    if (trackedViewRef.current) return
    trackedViewRef.current = true
    track('leaderboards_viewed', {
      provider: activeProvider,
      provider_count: leaderboards.length,
      board_count: leaderboards.reduce((sum, l) => sum + l.boards.length, 0),
    })
  }, [activeProvider, leaderboards])

  // Close a click-opened tooltip when tapping elsewhere (mobile).
  useEffect(() => {
    if (!openHelp) return
    const onDown = (e: MouseEvent | TouchEvent) => {
      if (helpRef.current && !helpRef.current.contains(e.target as Node)) setOpenHelp(null)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('touchstart', onDown)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('touchstart', onDown)
    }
  }, [openHelp])

  const lb = leaderboards.find(l => l.provider === activeProvider) ?? leaderboards[0]

  if (!lb || lb.boards.length === 0) {
    return (
      <div className="lb-page">
        <SubpageHeader />
        <div className="lb-hdr"><h1>🏆 {t('leaderboards')}</h1></div>
        <div className="lb-empty">No leaderboards yet — add a completed tournament to get started.</div>
      </div>
    )
  }

  const availableCategories = CATEGORIES.filter(c => lb.boards.some(b => b.category === c.id))
  const pointsActive = active === 'points' && activeProvider === 'bat'
  const effectiveActive = pointsActive
    ? active
    : (availableCategories.some(c => c.id === active) ? (active as LeaderboardCategory) : availableCategories[0]?.id ?? (active as LeaderboardCategory))
  // Years present on this provider's winners boards, newest first.
  const winnersYears = Array.from(new Set(
    lb.boards.flatMap(b => {
      const y = b.category === 'winners' ? winnersYearOf(b.id) : null
      return y ? [y] : []
    }),
  )).sort((a, b) => b.localeCompare(a))
  const selectedWinnersYear =
    winnersYear && winnersYears.includes(winnersYear) ? winnersYear : winnersYears[0] ?? null
  const visible = effectiveActive === 'winners'
    // One year at a time: every event is listed per year, so showing them all
    // at once would repeat each event board once per year.
    ? lb.boards.filter(b => b.category === 'winners' && winnersYearOf(b.id) === selectedWinnersYear)
    : lb.boards.filter(b => b.category === effectiveActive)
  const multiProvider = leaderboards.length > 1

  return (
    <div className="lb-page">
      <SubpageHeader />
      <div className="lb-hdr">
        <h1>🏆 {t('leaderboards')}</h1>
        {!multiProvider && (
          <div className="lb-sub">{PROVIDER_LABELS[lb.provider]} · {lb.boards.length} boards</div>
        )}
      </div>
      {multiProvider && (
        <div className="lb-provider-tabs">
          {leaderboards.map(l => (
            <button key={l.provider}
              className={`lb-provider-tab ${activeProvider === l.provider ? 'lb-active' : ''}`}
              onClick={() => setActiveProvider(l.provider)}>
              {PROVIDER_LABELS[l.provider]}
            </button>
          ))}
        </div>
      )}
      <div className="lb-search" ref={searchRef}>
        <input
          type="text"
          className="lb-search-input"
          placeholder={t('lbSearchPlaceholder')}
          value={query}
          onChange={e => setQuery(e.target.value)}
          onFocus={() => { if (hits.length) setSearchOpen(true) }}
        />
        {query && (
          <button type="button" className="lb-search-clear" aria-label={t('clearSearch')}
            onClick={() => { setQuery(''); setHits([]); setSearchOpen(false) }}>✕</button>
        )}
        {searchOpen && hits.length > 0 && (
          <div className="lb-search-results">
            {hits.map(h => (
              <button key={h.slug} type="button" className="lb-search-row"
                onClick={() => { setSearchOpen(false); router.push(`/player/${h.provider}/${h.slug}`) }}>
                <span className="lb-search-name">{h.name}</span>
                {h.club && <span className="lb-search-club">{h.club}</span>}
              </button>
            ))}
          </div>
        )}
        {searchOpen && query.trim().length > 0 && hits.length === 0 && (
          <div className="lb-search-results"><div className="lb-search-empty">{t('lbSearchEmpty')}</div></div>
        )}
      </div>
      <div className="lb-tabs">
        {availableCategories.map(c => (
          <button key={c.id}
            className={`lb-tab ${effectiveActive === c.id ? 'lb-active' : ''}`}
            onClick={() => setActive(c.id)}>
            {t(c.key)}
          </button>
        ))}
        {activeProvider === 'bat' && (
          <button
            className={`lb-tab ${pointsActive ? 'lb-active' : ''}`}
            onClick={() => setActive('points')}>
            {t('lbPoints')}
          </button>
        )}
      </div>
      {!pointsActive && effectiveActive === 'ranking' && activeRankingPublishDate && (
        <div className="lb-sub lb-ranking-asof">
          {t('lbRankingAsOf')} {formatPublishDate(activeRankingPublishDate, lang)}{rankingWeekKey && ` (${rankingWeekKey})`}
          {(activeProvider === 'bat' || activeProvider === 'bwf') && rankingIds?.[activeProvider] && (
            <a
              className="lb-ranking-src"
              href={rankingOverviewHref(activeProvider, rankingIds[activeProvider]!)}
              target="_blank"
              rel="noopener noreferrer"
              title={t('lbRankingSource')}
              aria-label={t('lbRankingSource')}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M14 3h7v7" />
                <path d="M10 14L21 3" />
                <path d="M21 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5" />
              </svg>
            </a>
          )}
        </div>
      )}
      {!pointsActive && effectiveActive === 'winners' && winnersYears.length > 0 && (
        <div className="lb-sub lb-winners-year">
          <label htmlFor="lb-winners-year">{t('lbWinnersYear')}</label>
          <select
            id="lb-winners-year"
            value={selectedWinnersYear ?? ''}
            onChange={(e) => setWinnersYear(e.target.value)}
          >
            {winnersYears.map(y => <option key={y} value={y}>{y}</option>)}
          </select>
        </div>
      )}
      {pointsActive && <PointsTableReference />}
      {!pointsActive && <div className="lb-grid">
        {visible.map(b => {
          // Winners boards are titled with the raw event label ("BS U13"), so
          // the per-board help convention would look up "BS U13Help" and fall
          // back to printing that string; they share one explanation instead.
          const helpKey = (b.category === 'winners' ? 'lbWinnersHelp' : `${b.titleKey}Help`) as TKey
          const isOpen = openHelp === b.id
          return (
          <div key={b.id} className="lb-card" id={b.id}>
            <h3>
              <span>
                <span className="lb-card-ico">{b.icon}</span>{t(b.titleKey as TKey)}
                {b.category !== 'ranking' && (
                  <span
                    ref={isOpen ? helpRef : undefined}
                    className={`lb-help ${isOpen ? 'lb-help-open' : ''}`}
                  >
                    <button
                      type="button"
                      className="lb-help-btn"
                      aria-label={t(helpKey)}
                      onClick={(e) => { e.preventDefault(); setOpenHelp(isOpen ? null : b.id) }}
                    >?</button>
                    <span className="lb-help-tip" role="tooltip">{t(helpKey)}</span>
                  </span>
                )}
              </span>
              {PROJECTED_BOARDS[b.id] && activeProvider === 'bat' && projectedReady && (
                <label
                  className="lb-projected-toggle"
                  title="Projection of next week's publication. Top-50 cohort, top-30 shown — Δ is movement within this group. In-progress tournaments count at their next-round floor and refresh within ~15 min. Excludes tournaments BAT counts but we haven't ingested. Right after a publish the projection nearly matches official and diverges through the week."
                >
                  <input
                    type="checkbox"
                    checked={projectedOn.has(b.id)}
                    disabled={!projectedReady.ready}
                    onChange={(e) => toggleProjected(b.id, e.target.checked)}
                  />
                  Next Ranking (beta)
                  {!projectedReady.ready && (
                    <span className="lb-projected-progress">
                      {' '}backfill in progress ({projectedReady.have}/{projectedReady.total})
                    </span>
                  )}
                </label>
              )}
              {b.qualifier && <span className="lb-card-qual">{t(b.qualifier as TKey)}</span>}
            </h3>
            {(() => {
              if (PROJECTED_BOARDS[b.id] && projectedOn.has(b.id)) {
                const data = projectedData[b.id]
                if (!data?.ready) {
                  return <div className="lb-empty" style={{ padding: '12px 0' }}>{projectedLoading.has(b.id) ? '…' : '—'}</div>
                }
                return (
                  <table className="lb-projected-table">
                    <thead>
                      <tr><th></th><th colSpan={2}>Official</th><th colSpan={2}>Next</th><th>Δ</th></tr>
                      <tr><th>Player</th><th>Rank</th><th>Pts</th><th>Rank</th><th>Pts</th><th></th></tr>
                    </thead>
                    <tbody>
                      {data.entries.slice(0, PROJECTED_DISPLAY_LIMIT).map((e) => (
                        <tr key={`${e.slug}::${e.partnerName ?? ''}`}>
                          <td>
                            {e.name}
                            {e.partnerName && (
                              <span className="lb-projected-partner">{e.partnerName}</span>
                            )}
                          </td>
                          <td>{e.officialRank}</td>
                          <td>{e.officialPoints.toLocaleString()}</td>
                          <td>{e.projectedRank}</td>
                          <td>{e.projectedPoints.toLocaleString()}</td>
                          <td>{e.delta === 0
                            ? '—'
                            : e.delta > 0
                              ? <span className="lb-rk-delta-up">▲{e.delta}</span>
                              : <span className="lb-rk-delta-down">▼{-e.delta}</span>}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )
              }
              if (b.entries.length === 0) {
                return <div className="lb-empty" style={{ padding: '12px 0' }}>—</div>
              }
              const isExpanded = expandedBoards.has(b.id)
              // Every board (ranking + headline/discipline/character/activity)
              // collapses to the top 10 with a Show more / Show less toggle.
              // Ranking caps at 30 entries (set by leaderboards/page.tsx);
              // other categories cap at 25 (set by playerIndex.ts) — both
              // share the same UI affordance here.
              const visibleEntries = isExpanded
                ? b.entries
                : b.entries.slice(0, BOARD_COLLAPSED_LIMIT)
              const hasMore = b.entries.length > BOARD_COLLAPSED_LIMIT
              return (
                <>
                  {visibleEntries.map(e => {
                    const provider = e.provider ?? lb.provider
                    // A winners row identifies a tournament, not a standing:
                    // the trophy replaces the rank number, the tournament
                    // leads, and the champion (or both champions of a pairing)
                    // sits where the value normally does.
                    if (b.category === 'winners') {
                      const champions = [{ name: e.name, slug: e.slug }, ...(e.partners ?? [])]
                      return (
                        <div key={`${e.rank}-${e.slug}`} className="lb-row lb-row-winner">
                          <div className="lb-rk lb-rk-trophy" aria-hidden="true">🏆</div>
                          <div>
                            {/* Champion first: these cards are narrow, and a
                                side-by-side split wraps long tournament names
                                into a four-line column. */}
                            <div className="lb-pair lb-winner-names">
                              {champions.map((c, i) => (
                                <span key={`${i}-${c.slug}`}>
                                  {i > 0 && <span className="lb-pair-sep"> / </span>}
                                  <Link href={`/player/${provider}/${c.slug}`} prefetch={false}
                                    className="lb-pair-name">{c.name}</Link>
                                </span>
                              ))}
                            </div>
                            <div className="lb-winner-tn">{e.tournamentName ?? e.display}</div>
                            <div className="lb-club">
                              {[e.tournamentDateIso, (e.clubs ?? [e.primaryClub]).filter(Boolean).join(' · ')]
                                .filter(Boolean).join(' · ')}
                            </div>
                          </div>
                        </div>
                      )
                    }
                    const rowClass = `lb-row${e.extra ? ' lb-row-extra' : ''}${b.category === 'ranking' ? ' lb-row-ranking' : ''}`
                    const rank = (
                      <div className={`lb-rk ${e.rank === 1 ? 'lb-r1' : e.rank === 2 ? 'lb-r2' : e.rank === 3 ? 'lb-r3' : ''}`}>
                        <span className="lb-rk-n">{e.rank}</span>
                        {effectiveActive === 'ranking' && renderRankDelta(e.rank, e.previousRank)}
                      </div>
                    )
                    {/* Hide the club/country line on rows that carry a flag
                        (BWF ranking rows) — the country is already conveyed
                        by the flag icon. */}
                    // A pairing from two clubs names both — the row belongs to
                    // both players, and showing one club labels the other player
                    // with a club they are not in.
                    const club = !e.flagUrl
                      ? <div className="lb-club">{(e.clubs ?? [e.primaryClub]).join(' · ')}</div>
                      : null
                    const tail = (
                      <>
                        {e.extra && <div className="lb-extra">{e.extra}</div>}
                        <div className="lb-val">{e.display}</div>
                      </>
                    )
                    // A player can hold several pairings in one doubles board,
                    // so the slug is not unique here — the rank is.
                    const key = `${e.rank}-${e.slug}`
                    // A pairing names two players and the row belongs to both,
                    // so each name gets its own link. That means the row can't
                    // itself be a link (nested anchors are invalid), hence the
                    // split — singles rows keep the whole-row click target.
                    if (e.partners && e.partners.length > 0) {
                      return (
                        <div key={key} className={rowClass}>
                          {rank}
                          <div>
                            <div className="lb-pair">
                              {e.flagUrl && <img className="lb-flag" src={e.flagUrl} alt="" />}
                              <Link href={`/player/${provider}/${e.slug}`} prefetch={false} className="lb-pair-name">{e.name}</Link>
                              {e.partners.map((p, i) => (
                                <span key={`${i}-${p.slug}`}>
                                  <span className="lb-pair-sep"> / </span>
                                  <Link href={`/player/${provider}/${p.slug}`} prefetch={false} className="lb-pair-name">{p.name}</Link>
                                </span>
                              ))}
                            </div>
                            {club}
                          </div>
                          {tail}
                        </div>
                      )
                    }
                    return (
                      <Link key={key} href={`/player/${provider}/${e.slug}`}
                        prefetch={false} className={rowClass}>
                        {rank}
                        <div>
                          <div>
                            {e.flagUrl && <img className="lb-flag" src={e.flagUrl} alt="" />}
                            {e.name}
                          </div>
                          {club}
                        </div>
                        {tail}
                      </Link>
                    )
                  })}
                  {hasMore && (
                    <button
                      type="button"
                      className="lb-show-more"
                      onClick={() => toggleBoardExpansion(b.id)}
                    >
                      {isExpanded
                        ? t('leaderboardsShowLess')
                        : t('leaderboardsShowMore')}
                    </button>
                  )}
                </>
              )
            })()}
          </div>
        )})}
      </div>}
    </div>
  )
}
