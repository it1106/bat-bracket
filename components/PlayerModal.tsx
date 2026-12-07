'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import type { PlayerProfile, MatchEntry, ProviderTag, DrawInfo } from '@/lib/types'
import { knockoutDrawsOf } from '@/lib/pathDraws'
import FollowButton from '@/components/FollowButton'
import { useLanguage } from '@/lib/LanguageContext'
import { roundStageRank } from '@/lib/i18n'
import { formatDob } from '@/lib/age'
import { fetchBwfAges, type BwfAge } from '@/lib/bwfAgesClient'
import { pct } from '@/lib/playerStats'
import { formatMatchTime, upcomingCourt, upcomingMatchNo } from '@/lib/upcoming-match'

interface Props {
  profile: PlayerProfile | null
  loading: boolean
  onClose: () => void
  onH2HClick?: (h2hUrl: string, m: MatchEntry) => void
  onPlayerClick?: (playerId: string) => void
  provider?: ProviderTag
  /** The tournament's draws, used to tell knockout draws from group draws. */
  draws?: DrawInfo[]
  /** Opens the path to the final for one of the player's knockout draws. */
  onPathClick?: (drawNum: string, drawName: string) => void
  /** The tournament the player window is open on; with it, a follow button is shown. */
  tournamentId?: string
  replaceOnFullProfile?: boolean
}


function scoreStr(entry: MatchEntry, tr: { walkover: string; vsMatch: string; retired: string }): string {
  if (entry.walkover) return tr.walkover
  if (entry.scores.length === 0) return tr.vsMatch
  // A retirement is shown as a pill next to the score, not in this string.
  return entry.scores.map((s) => `${s.t1}–${s.t2}`).join(', ')
}

export default function PlayerModal({ profile, loading, onClose, onH2HClick, onPlayerClick, provider, draws, onPathClick, tournamentId, replaceOnFullProfile }: Props) {
  const { t, abbrevRound, lang } = useLanguage()
  const scoreTr = { walkover: t('walkover'), vsMatch: t('vsMatch'), retired: t('retired') }
  const [activeEventIds, setActiveEventIds] = useState<Set<string>>(new Set())
  const [fullProfile, setFullProfile] = useState<{ slug: string; provider: ProviderTag } | null>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  useEffect(() => { setActiveEventIds(new Set()); setFullProfile(null) }, [profile?.playerId])

  useEffect(() => {
    if (!profile?.name) return
    const p: ProviderTag = provider ?? 'bat'
    const url = `/api/players/exists?provider=${p}&name=${encodeURIComponent(profile.name)}`
    fetch(url)
      .then(r => r.json())
      .then(d => { if (d?.exists && d?.slug) setFullProfile({ slug: d.slug, provider: p }) })
      .catch(() => { /* silent — modal still works without the link */ })
  }, [profile?.name, provider])

  // BWF date of birth and age, looked up by the player's BWF id. Stays empty
  // when BWF has no date of birth on file or the lookup fails.
  const bwfPlayerId = (provider ?? 'bat') === 'bwf' ? profile?.playerId ?? '' : ''
  const [bwfAge, setBwfAge] = useState<BwfAge | null>(null)
  useEffect(() => {
    setBwfAge(null)
    if (!bwfPlayerId) return
    let cancelled = false
    void fetchBwfAges([bwfPlayerId], { cancelled: () => cancelled })
      .then((ages) => { if (!cancelled) setBwfAge(ages[bwfPlayerId] ?? null) })
    return () => { cancelled = true }
  }, [bwfPlayerId])

  const toggleEvent = (id: string) => {
    setActiveEventIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id); else next.add(id)
      return next
    })
  }

  if (!loading && !profile) return null

  const eventShortName = (name: string) => name.split(' (')[0].trim().toLowerCase()
  const activeEventShortNames = profile
    ? profile.events.filter((e) => activeEventIds.has(e.eventId)).map((e) => eventShortName(e.name))
    : []
  const matchInActiveEvent = (m: MatchEntry) => {
    if (activeEventIds.size === 0) return true
    if (m.eventId && activeEventIds.has(m.eventId)) return true
    const drawLower = m.draw.toLowerCase()
    return activeEventShortNames.some((n) => drawLower === n || drawLower.includes(n) || n.includes(drawLower))
  }

  // The player's own flag, from their entry in any match (BWF only; BAT
  // matches carry no flags).
  const selfFlag = (() => {
    if (!profile?.playerId) return null
    for (const m of profile.matches) {
      const me = [...m.team1, ...m.team2].find(p => p.playerId === profile.playerId && p.countryFlagUrl)
      if (me) return { url: me.countryFlagUrl!, country: me.country ?? '' }
    }
    return null
  })()

  // BAT knockout draws only: the path is read from a BAT bracket.
  const pathDraws = profile && onPathClick && (provider ?? 'bat') === 'bat'
    ? knockoutDrawsOf(profile.matches, draws)
    : []

  return (
    <div className="pm-overlay" onClick={onClose}>
      <div className="pm-modal" onClick={(e) => e.stopPropagation()}>
        <button className="pm-close" onClick={onClose} aria-label={t('close')}>✕</button>

        {loading && (
          <div className="pm-skeleton" role="status" aria-busy="true">
            <span className="sr-only">{t('loadingPlayer')}</span>
            <div className="pm-skel-line pm-skel-title" />
            <div className="pm-skel-line pm-skel-sub" />
            <div className="pm-skel-banner" />
            <div className="pm-skel-cells">
              <div className="pm-skel-cell" />
              <div className="pm-skel-cell" />
              <div className="pm-skel-cell" />
            </div>
            <div className="pm-skel-row" />
            <div className="pm-skel-row" />
            <div className="pm-skel-row" />
          </div>
        )}

        {!loading && profile && (
          <>
            <div className="pm-header">
              <div className="pm-name">
                {selfFlag && <img className="pm-flag" src={selfFlag.url} alt={selfFlag.country} />}
                {profile.name}
              </div>
              {(profile.club || profile.yob) && (
                <div className="pm-club">
                  {[profile.club, profile.yob ? `${t('yob')}: ${profile.yob}` : ''].filter(Boolean).join(' · ')}
                </div>
              )}
              {bwfAge?.dob && (
                <div className="pm-club pm-dob">
                  🎂 {formatDob(bwfAge.dob, lang)}
                  {bwfAge.age != null && <> · {t('ppAgeYears').replace('{n}', String(bwfAge.age))}</>}
                </div>
              )}
              {fullProfile && (
                <Link href={`/player/${fullProfile.provider}/${fullProfile.slug}`} replace={replaceOnFullProfile} className="pm-full-profile-link">
                  {t('viewFullProfile')} →
                </Link>
              )}
              {tournamentId && profile.playerId && (provider ?? 'bat') === 'bat' && (
                <FollowButton tournamentId={tournamentId} playerId={profile.playerId} playerName={profile.name} clubName={profile.club || undefined} />
              )}
              {profile.stats && (() => {
                const s = profile.stats
                const fmt = (r: { wins: number; losses: number }) => `${r.wins}–${r.losses}`
                return (
                  <div className="pm-stats">
                    <div className="pm-stats-banner">
                      <div className="pm-stats-banner-label">{t('statsCareer')}</div>
                      <div className="pm-stats-banner-value">
                        <span className="pm-stats-banner-career">{fmt(s.total.career)}</span>
                        <span className="pm-stats-banner-ytd">({fmt(s.total.ytd)})</span>
                      </div>
                      {(() => {
                        const p = pct(s.total.career)
                        if (p === null) return null
                        return (
                          <>
                            <div className="pm-stats-banner-bar">
                              <div className="pm-stats-banner-bar-fill" style={{ width: `${p}%` }} />
                            </div>
                            <div className="pm-stats-banner-bar-caption">
                              <span>{t('winRate')}</span>
                              <span className="pm-stats-banner-bar-pct">{p}%</span>
                            </div>
                          </>
                        )
                      })()}
                    </div>
                    <div className="pm-stats-cells">
                      {(['singles','doubles','mixed'] as const).map((k) => {
                        const p = pct(s[k].career)
                        return (
                          <div key={k} className="pm-stats-cell">
                            <div className="pm-stats-cell-label">{t(`stats${k.charAt(0).toUpperCase()+k.slice(1)}` as 'statsSingles'|'statsDoubles'|'statsMixed')}</div>
                            <div className="pm-stats-cell-value">{fmt(s[k].career)}</div>
                            <div className="pm-stats-cell-ytd">({fmt(s[k].ytd)})</div>
                            {p !== null && (
                              <>
                                <div className="pm-stats-cell-bar">
                                  <div className="pm-stats-cell-bar-fill" style={{ width: `${p}%` }} />
                                </div>
                                <div className="pm-stats-cell-pct">{p}%</div>
                              </>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  </div>
                )
              })()}
            </div>

            {profile.events.length > 0 && (
              <div className="pm-section">
                <div className="pm-section-title">{t('eventsEntered')}</div>
                <div className="pm-events">
                  {profile.events.map((ev) => (
                    <button
                      key={ev.eventId}
                      type="button"
                      className={`pm-event-pill${activeEventIds.has(ev.eventId) ? ' active' : ''}`}
                      onClick={() => toggleEvent(ev.eventId)}
                    >{lang === 'th' ? ev.name.replace(/\s+with\s+/i, ' คู่กับ ') : ev.name}</button>
                  ))}
                </div>
              </div>
            )}

            {pathDraws.length > 0 && onPathClick && (
              <div className="pm-section">
                <div className="pm-events">
                  {pathDraws.map((d) => (
                    <button
                      key={d.drawNum}
                      type="button"
                      className="pm-event-pill ptf-open"
                      onClick={() => onPathClick(d.drawNum, d.name)}
                    >{pathDraws.length > 1 ? `${t('pathToFinal')} · ${d.name}` : t('pathToFinal')}</button>
                  ))}
                </div>
              </div>
            )}

            {profile.matches.length > 0 && (
              <div className="pm-section">
                <div className="pm-section-title">{t('matchResults')}</div>
                <div className="pm-matches">
                  {profile.matches
                    .map((m, idx) => ({ m, idx }))
                    .filter(({ m }) => m.team1.length > 0 && m.team2.length > 0 && matchInActiveEvent(m))
                    // Earliest round first (R128 … QF, SF, F); ties keep feed order.
                    .sort((a, b) => roundStageRank(a.m.round) - roundStageRank(b.m.round) || a.idx - b.idx)
                    .map(({ m }, i) => {
                    const renderName = (p: import('@/lib/types').MatchPlayer, pi: number, teamNum: 1 | 2) => {
                      const isProfilePlayer = !!profile.playerId && p.playerId === profile.playerId
                      const dotClass = isProfilePlayer && m.winner !== null
                        ? (m.winner === teamNum ? ' pm-tracked-win' : ' pm-tracked-loss')
                        : ''
                      return (
                        <div
                          key={pi}
                          className={`${onPlayerClick && p.playerId ? 'pm-player-link' : ''}${dotClass}`}
                          onClick={onPlayerClick && p.playerId ? () => onPlayerClick(p.playerId) : undefined}
                        >
                          {p.countryFlagUrl && (
                            <img className="pm-flag" src={p.countryFlagUrl} alt={p.country ?? ''} />
                          )}
                          {p.name}
                        </div>
                      )
                    }
                    // A match still to be played says where and when instead of
                    // how it went: the court it is on and its place in that
                    // court's queue take the slot a finished match gives to its
                    // duration.
                    const toPlay = !!m.scheduledTime && !m.scores.length && !m.walkover
                    const court = toPlay ? upcomingCourt(m) : ''
                    const matchNo = toPlay ? upcomingMatchNo(m) : ''
                    const whereHtml = court || matchNo ? (
                      <span className="pm-match-where">
                        {court && <span className="pm-match-court">{court}</span>}
                        {matchNo && <span className="pm-match-oop" title={`Match ${matchNo} on ${court}`}>M{matchNo}</span>}
                      </span>
                    ) : null
                    return (
                    <div key={i} className="pm-match">
                      {/* Meta: draw + round */}
                      <div className="pm-match-meta">
                        <span className="pm-match-draw">{m.draw}</span>
                        <span className="pm-match-round">{abbrevRound(m.round)}</span>
                        {m.winner !== null && m.duration && <span className="pm-match-duration">{m.duration}</span>}
                        {whereHtml && <span className="pm-d">{whereHtml}</span>}
                        {m.nowPlaying && (
                          <span className="ms-now-playing-wrap">
                            <span className="ms-now-playing" title={t('nowPlaying')} />
                            <span className="ms-now-playing-pill">{t('nowPlaying')}</span>
                          </span>
                        )}
                        {m.h2hUrl && onH2HClick && m.team1.length > 0 && m.team2.length > 0 && (
                          <button
                            className="ms-h2h-inline"
                            onClick={() => onH2HClick(m.h2hUrl!, m)}
                            title={t('h2hButton')}
                          >{t('h2hButton')}</button>
                        )}
                      </div>

                      {/* Desktop: team1 | score | team2 */}
                      <div className={`pm-match-team pm-d${m.winner === 1 ? ' winner' : ''}`}>
                        {m.team1.length ? m.team1.map((p, pi) => renderName(p, pi, 1)) : m.winner !== null ? <div className="pm-bye">{t('bye')}</div> : null}
                      </div>
                      <div className="pm-match-score pm-d">
                        {m.walkover ? <span className="wo-pill">{t('walkover')}</span> : toPlay ? formatMatchTime(m.scheduledTime!, lang) : scoreStr(m, scoreTr)}
                        {m.retired && m.scores.length > 0 && <span className="wo-pill">{t('retired')}</span>}
                      </div>
                      <div className={`pm-match-team pm-d${m.winner === 2 ? ' winner' : ''}`}>
                        {m.team2.length ? m.team2.map((p, pi) => renderName(p, pi, 2)) : m.winner !== null ? <div className="pm-bye">{t('bye')}</div> : null}
                      </div>

                      {/* Mobile: two-row scoreboard */}
                      <div className="pm-board pm-m">
                        <div className={`pm-board-row${m.winner === 1 ? ' winner' : ''}`}>
                          <div className="pm-board-players">
                            {m.team1.length ? m.team1.map((p, pi) => renderName(p, pi, 1)) : m.winner !== null ? <div className="pm-bye">{t('bye')}</div> : null}
                          </div>
                          {m.walkover
                            ? (m.winner === 1 ? <span className="wo-pill">{t('walkover')}</span> : null)
                            : <>{m.scores.map((s, si) => <span key={si} className="pm-board-set">{s.t1}</span>)}{m.retired && <span className={`wo-pill${m.winner === 1 ? '' : ' wo-pill--ghost'}`} aria-hidden={!(m.winner === 1)}>{t('retired')}</span>}</>
                          }
                        </div>
                        <div className={`pm-board-row${m.winner === 2 ? ' winner' : ''}`}>
                          <div className="pm-board-players">
                            {m.team2.length ? m.team2.map((p, pi) => renderName(p, pi, 2)) : m.winner !== null ? <div className="pm-bye">{t('bye')}</div> : null}
                          </div>
                          {m.walkover
                            ? (m.winner === 2 ? <span className="wo-pill">{t('walkover')}</span> : null)
                            : <>{m.scores.map((s, si) => <span key={si} className="pm-board-set">{s.t2}</span>)}{m.retired && <span className={`wo-pill${m.winner === 2 ? '' : ' wo-pill--ghost'}`} aria-hidden={!(m.winner === 2)}>{t('retired')}</span>}</>
                          }
                        </div>
                      </div>
                      {toPlay && (
                        <div className="pm-board-scheduled pm-m">
                          <span>{formatMatchTime(m.scheduledTime!, lang)}</span>
                          {whereHtml}
                        </div>
                      )}
                    </div>
                  )})}
                </div>
              </div>
            )}

            {profile.matches.length === 0 && profile.events.length === 0 && (
              <div className="pm-empty">{t('noPlayerMatches')}</div>
            )}
          </>
        )}
      </div>
    </div>
  )
}
