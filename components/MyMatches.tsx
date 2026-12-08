'use client'

import { useEffect, useState, type MouseEvent } from 'react'
import { abbrevRoundL } from '@/lib/i18n'
import { useLanguage } from '@/lib/LanguageContext'
import { loadMyMatches, type MyMatch } from '@/lib/myMatches'
import { shortDate } from '@/lib/push/text'
import type { PlayerFollow } from '@/lib/push/types'
import { getTodayIso } from '@/lib/today'
import type { TournamentInfo } from '@/lib/types'
import { buildUrlSearch } from '@/lib/urlState'

interface Props {
  tournaments: TournamentInfo[]
  follows: PlayerFollow[]
  onOpenMatch: (match: MyMatch) => void
}

export default function MyMatches({ tournaments, follows, onOpenMatch }: Props) {
  const { lang, t } = useLanguage()
  const [result, setResult] = useState<Awaited<ReturnType<typeof loadMyMatches>> | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    let refreshing = false
    async function refresh() {
      if (refreshing) return
      refreshing = true
      try {
        const next = await loadMyMatches(tournaments, follows, getTodayIso(), controller.signal)
        if (!controller.signal.aborted) setResult(next)
      } finally {
        refreshing = false
      }
    }
    setResult(null)
    void refresh()
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refresh()
    }
    const interval = window.setInterval(onVisible, 60_000)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      controller.abort()
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [tournaments, follows])

  const open = (event: MouseEvent<HTMLAnchorElement>, match: MyMatch) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    onOpenMatch(match)
  }

  return (
    <section aria-labelledby="my-matches-heading" className="space-y-3">
      <h2 id="my-matches-heading" className="text-[length:calc(16px*var(--text-scale))] font-bold text-[var(--fg)]">
        {t('myMatches')}
      </h2>
      {result?.matches.length ? (
        <ul className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {result.matches.map(match => (
            <li key={match.playerKey} className="min-w-0">
              <a
                href={buildUrlSearch({ tournament: match.tournament.id, view: 'matches', day: match.day.date, match: match.key })}
                onClick={event => open(event, match)}
                className="flex h-full min-w-0 gap-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3.5 shadow-sm hover:border-[var(--brand)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--brand)]"
              >
                <div className="min-w-0 flex-1 space-y-1 break-words">
                  <div className="text-[length:calc(14px*var(--text-scale))] font-bold leading-snug text-[var(--fg)]">{match.player}</div>
                  {match.partner && (
                    <div className="text-[length:calc(12px*var(--text-scale))] text-[var(--fg)]">
                      {t('myMatchWithPartner').replace('{partner}', match.partner)}
                    </div>
                  )}
                  {match.opponent && (
                    <div className="text-[length:calc(12px*var(--text-scale))] text-[var(--fg)]">
                      {t('myMatchVersus').replace('{opponent}', match.opponent)}
                    </div>
                  )}
                  {(match.event || match.round) && (
                    <div className="text-[length:calc(12px*var(--text-scale))] font-semibold leading-snug text-[var(--fg)]">
                      {[match.event, abbrevRoundL(match.round, lang)].filter(Boolean).join(' · ')}
                    </div>
                  )}
                  <div className="text-[length:calc(11px*var(--text-scale))] leading-snug text-[var(--muted)]">{match.tournament.name}</div>
                </div>
                <div className="max-w-[42%] shrink-0 space-y-1 break-words text-right">
                  <div className="text-[length:calc(13px*var(--text-scale))] font-bold tabular-nums text-[var(--brand-fg)]">
                    {shortDate(match.day.dateIso, lang)} · {match.time
                      ? match.notBefore ? t('myMatchNotBefore').replace('{time}', match.time) : match.time
                      : t('myMatchTimeTba')}
                  </div>
                  <div className="text-[length:calc(12px*var(--text-scale))] font-semibold text-[var(--fg)]">
                    {match.court ? t('courtBadge').replace('{id}', match.court.number) : t('myMatchCourtTba')}
                  </div>
                  {match.court?.venue && (
                    <div className="text-[length:calc(11px*var(--text-scale))] leading-snug text-[var(--muted)]">{match.court.venue}</div>
                  )}
                </div>
                <span aria-hidden="true" className="self-center text-[var(--brand-fg)]">›</span>
              </a>
            </li>
          ))}
        </ul>
      ) : null}
      <div role="status" className="text-[length:calc(13px*var(--text-scale))] text-[var(--muted)] empty:hidden">
        {!result ? t('loadingMatches') : result.incomplete ? t('myMatchesIncomplete') : !result.matches.length ? t('myMatchesEmpty') : null}
      </div>
    </section>
  )
}
