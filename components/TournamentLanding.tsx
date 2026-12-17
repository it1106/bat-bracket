'use client'

import Link from 'next/link'
import type { ReactNode } from 'react'
import { useLanguage } from '@/lib/LanguageContext'
import { tournamentLabel } from '@/lib/tournamentLabel'
import { shortDate } from '@/lib/push/text'
import type { TournamentInfo } from '@/lib/types'

interface Props {
  tournaments: TournamentInfo[]
  recentPast: TournamentInfo[]
  loading: boolean
  myMatches?: ReactNode
  hasOlder: boolean
  filteredBySearch: boolean
  onSelectTournament: (id: string) => void
  onBrowseOlder: () => void
}

function TournamentCard({
  tn,
  lang,
  onSelect,
}: {
  tn: TournamentInfo
  lang: 'en' | 'th'
  onSelect: (id: string) => void
}) {
  const providerLabel = tn.provider === 'bwf' ? 'BWF' : 'BAT'
  const dateLabel = tn.startDateIso ? shortDate(tn.startDateIso, lang) : ''
  return (
    <button
      type="button"
      onClick={() => onSelect(tn.id)}
      className="group text-left rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--brand)] p-3.5 transition-colors flex flex-col gap-1.5 shadow-sm"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[length:calc(10px*var(--text-scale))] font-bold uppercase tracking-wide bg-[var(--bg)] text-[var(--brand-fg)] border border-[var(--border)]">
            {providerLabel}
          </span>
          {tn.level != null && tn.level > 0 && (
            <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[length:calc(10px*var(--text-scale))] font-semibold bg-[var(--info-bg)] text-[var(--info-fg)]">
              L{tn.level}
            </span>
          )}
        </div>
        {!tn.done && dateLabel && (
          <span className="inline-flex items-center gap-1 text-[length:calc(10px*var(--text-scale))] font-semibold text-green-600 dark:text-green-400">
            <span className="w-1.5 h-1.5 rounded-full bg-current" aria-hidden="true" />
            {dateLabel}
          </span>
        )}
        {tn.done && dateLabel && (
          <span className="text-[length:calc(11px*var(--text-scale))] text-[var(--muted)]">
            {dateLabel}
          </span>
        )}
      </div>
      <div className="text-[length:calc(13px*var(--text-scale))] font-semibold text-[var(--fg)] group-hover:text-[var(--brand-fg)] leading-snug line-clamp-2">
        {tn.name || tournamentLabel(tn, lang)}
      </div>
    </button>
  )
}

export default function TournamentLanding({
  tournaments,
  recentPast,
  loading,
  myMatches,
  hasOlder,
  filteredBySearch,
  onSelectTournament,
  onBrowseOlder,
}: Props) {
  const { lang, t } = useLanguage()
  const active = tournaments.filter((tn) => !tn.done)
  const recentShown = recentPast.slice(0, 6)

  return (
    <main className="max-w-4xl mx-auto px-4 sm:px-6 py-6 space-y-6">
      {myMatches}

      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1 max-w-xl">
            <h1 className="text-[length:calc(18px*var(--text-scale))] font-bold text-[var(--brand-fg)]">
              {t('landingHeroTitle')}
            </h1>
            <p className="text-[length:calc(13px*var(--text-scale))] text-[var(--muted)] leading-relaxed">
              {t('landingHeroSub')}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link
              href="/schedule"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--brand)] text-[length:calc(12px*var(--text-scale))] font-semibold text-[var(--fg)] whitespace-nowrap transition-colors"
            >
              📅 {t('schTitle')}
            </Link>
            <Link
              href="/leaderboards"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--brand)] text-[length:calc(12px*var(--text-scale))] font-semibold text-[var(--fg)] whitespace-nowrap transition-colors"
            >
              🏆 {t('landingOpenLeaderboards')}
            </Link>
          </div>
        </div>
      </section>

      {loading ? (
        <section className="space-y-3" aria-busy="true" aria-label={t('loading')}>
          <div className="h-4 w-48 rounded bg-[var(--border)] animate-pulse" />
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="h-20 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3.5 animate-pulse">
                <div className="h-3 w-20 rounded bg-[var(--border)] mb-2.5" />
                <div className="h-4 w-4/5 rounded bg-[var(--border)]" />
              </div>
            ))}
          </div>
        </section>
      ) : (
        <>
          <section className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[length:calc(12px*var(--text-scale))] font-semibold uppercase tracking-wide text-[var(--muted)]">
                {t('landingActiveSection')}
                {filteredBySearch && (
                  <span className="ml-1.5 normal-case tracking-normal font-normal">
                    · {t('filteredBySearch')}
                  </span>
                )}
              </h2>
            </div>
            {active.length > 0 ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {active.map((tn) => (
                  <TournamentCard key={tn.id} tn={tn} lang={lang} onSelect={onSelectTournament} />
                ))}
              </div>
            ) : (
              <div className="rounded-lg border border-dashed border-[var(--border)] bg-[var(--surface)] px-4 py-5 text-[length:calc(13px*var(--text-scale))] text-[var(--muted)]">
                {t('landingNoActive')}
              </div>
            )}
          </section>

          {recentShown.length > 0 && (
            <section className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-[length:calc(12px*var(--text-scale))] font-semibold uppercase tracking-wide text-[var(--muted)]">
                  {t('landingRecentSection')}
                </h2>
                {hasOlder && (
                  <button
                    type="button"
                    onClick={onBrowseOlder}
                    className="text-[length:calc(12px*var(--text-scale))] font-semibold text-[var(--brand-fg)] hover:underline"
                  >
                    {t('landingBrowseOlder')} →
                  </button>
                )}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {recentShown.map((tn) => (
                  <TournamentCard key={tn.id} tn={tn} lang={lang} onSelect={onSelectTournament} />
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </main>
  )
}
