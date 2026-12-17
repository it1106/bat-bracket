'use client'

import { Fragment, useState } from 'react'
import SubpageHeader from '@/components/SubpageHeader'
import { useLanguage } from '@/lib/LanguageContext'
import type { Lang } from '@/lib/i18n'

export interface ScheduleEvent {
  name: string
  /** ISO dates. */
  startDate: string
  endDate: string
  venue: string
  url: string
  level: number | null
  /** Shown in place of a missing level, e.g. "Super 300". */
  category: string | null
  deadline: string | null
  /** Entries are known to have closed, even with no deadline to show. */
  closed: boolean
  /** Link to the prospectus PDF, or null when none is published. */
  prospectus: string | null
}

/** Deadlines this close (in days) get the orange pill. */
const SOON_DAYS = 7

const format = (iso: string, lang: Lang, opts: Intl.DateTimeFormatOptions) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString(lang === 'th' ? 'th-TH' : 'en-GB', { timeZone: 'UTC', ...opts })
const dayMonth = (iso: string, lang: Lang) => format(iso, lang, { day: 'numeric', month: 'short' })

/** "5 – 11 Jan", "27 Nov – 2 Dec" or "5 Jan". */
export function dateRange(start: string, end: string, lang: Lang): string {
  if (start === end) return dayMonth(start, lang)
  const from = start.slice(0, 7) === end.slice(0, 7) ? String(Number(start.slice(8))) : dayMonth(start, lang)
  return `${from} – ${dayMonth(end, lang)}`
}

/** Level filter: a level, a category, or 'none' for events with neither yet. */
type LevelFilter = number | { category: string } | 'none' | null

const filterKey = (l: LevelFilter) => (l !== null && typeof l === 'object' ? `category:${l.category}` : String(l))
const filterOf = (e: ScheduleEvent): LevelFilter => e.level ?? (e.category ? { category: e.category } : 'none')

/** BAT's Thai-only categories, translated for English readers. */
const CATEGORY_EN: Record<string, string> = { 'คัดภาค': 'Regional qualifier', 'กีฬาหน่วยงานอื่นๆ': 'Other organisations' }
const categoryLabel = (category: string, lang: Lang) => (lang === 'en' && CATEGORY_EN[category]) || category

/** Events whose name holds every word typed, in any order, at the chosen level. */
export function filterEvents(events: ScheduleEvent[], query: string, level: LevelFilter): ScheduleEvent[] {
  const words = query.normalize('NFC').toLowerCase().split(/\s+/).filter(Boolean)
  return events.filter(e => {
    if (level !== null && filterKey(filterOf(e)) !== filterKey(level)) return false
    const name = e.name.normalize('NFC').toLowerCase()
    return words.every(w => name.includes(w))
  })
}

const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000)

/** Red once entries have closed, orange in the last SOON_DAYS, green before
 *  that. No pill when nothing says whether entries are still open. */
function Deadline({ event, today }: { event: ScheduleEvent; today: string }) {
  const { lang, t } = useLanguage()
  const { deadline } = event
  const left = deadline ? daysBetween(today, deadline) : null
  const passed = left !== null ? left < 0 : event.closed || event.startDate <= today
  if (left === null && !passed) return <span className="sch-none" title={t('schNoDeadline')} aria-label={t('schNoDeadline')}>—</span>
  const [tone, label] = passed || left === null ? ['passed', t('schPassed')]
    : left > SOON_DAYS ? ['open', t('schOpen')]
    : ['soon', left === 0 ? t('schLastDay') : left === 1 ? t('schDayLeft') : t('schDaysLeft').replace('{n}', String(left))]
  return (
    <span className="sch-due">
      {deadline && <span className={passed ? 'sch-none' : undefined}>{dayMonth(deadline, lang)}</span>}
      <span className={`sch-pill sch-pill--${tone}`}>{label}</span>
    </span>
  )
}

/** Upcoming BAT tournaments: a table, whose rows become cards on a phone
 *  (globals.css). The explicit roles keep it a table for screen readers once
 *  CSS has changed its display. */
export default function ScheduleView({ events, today }: { events: ScheduleEvent[]; today: string }) {
  const { lang, t } = useLanguage()
  const [query, setQuery] = useState('')
  const [level, setLevel] = useState<LevelFilter>(null)
  const shown = filterEvents(events, query, level)
  const levels: LevelFilter[] = [
    null,
    ...Array.from(new Set(events.map(e => e.level).filter((l): l is number => l !== null))).sort((a, b) => a - b),
    ...Array.from(new Set(events.filter(e => e.level === null).map(e => e.category).filter((c): c is string => !!c))).sort()
      .map(category => ({ category })),
    ...(events.some(e => filterOf(e) === 'none') ? ['none' as const] : []),
  ]
  const months: Array<{ key: string; events: ScheduleEvent[] }> = []
  for (const e of shown) {
    const key = e.startDate.slice(0, 7)
    const last = months[months.length - 1]
    if (last?.key === key) last.events.push(e)
    else months.push({ key, events: [e] })
  }
  return (
    <div className="lb-page">
      <SubpageHeader />
      <div className="lb-hdr">
        <h1>{t('schTitle')}</h1>
        <div className="lb-sub">
          {t('schSource')}{' '}
          <a href="https://badmintonthai.or.th/events/" target="_blank" rel="noopener noreferrer">badmintonthai.or.th</a>
        </div>
      </div>
      {events.length > 0 && (
        <div className="sch-filters">
          <div className="lb-search">
            <input type="search" className="lb-search-input" value={query} onChange={e => setQuery(e.target.value)}
              placeholder={t('schSearch')} aria-label={t('schSearch')} autoComplete="off" />
            {query && <button type="button" className="lb-search-clear" onClick={() => setQuery('')} aria-label={t('schClear')}>✕</button>}
          </div>
          <div className="sch-levels" role="group" aria-label={t('schLevel')}>
            {levels.map(l => (
              <button key={filterKey(l)} type="button" aria-pressed={filterKey(level) === filterKey(l)}
                className={`lb-tab${filterKey(level) === filterKey(l) ? ' lb-active' : ''}`} onClick={() => setLevel(l)}>
                {l === null ? t('schAllLevels') : l === 'none' ? t('schNoLevel')
                  : typeof l === 'object' ? categoryLabel(l.category, lang) : `L${l}`}
              </button>
            ))}
          </div>
        </div>
      )}
      <div role="status" className={events.length > 0 && shown.length === 0 ? 'lb-empty' : undefined}>
        {events.length > 0 && shown.length === 0 && t('schNoMatch')}
      </div>
      {events.length === 0 ? <div className="lb-empty">{t('schEmpty')}</div> : shown.length > 0 && (
        <table className="sch-table" role="table">
          <thead role="rowgroup">
            <tr role="row">
              <th role="columnheader" scope="col">{t('schEvent')}</th>
              <th role="columnheader" scope="col">{t('schDate')}</th>
              <th role="columnheader" scope="col">{t('schLocation')}</th>
              <th role="columnheader" scope="col">{t('schLevel')}</th>
              <th role="columnheader" scope="col">{t('schDeadline')}</th>
              <th role="columnheader" scope="col">{t('schProspectus')}</th>
            </tr>
          </thead>
          <tbody role="rowgroup">
            {months.map(m => (
              <Fragment key={m.key}>
                <tr role="row" className="sch-month">
                  <th role="rowheader" scope="rowgroup" colSpan={6}>{format(`${m.key}-01`, lang, { month: 'long', year: 'numeric' })}</th>
                </tr>
                {m.events.map(e => (
                  <tr role="row" key={`${e.url}|${e.startDate}`} className="sch-row">
                    <td role="cell" className="sch-name">
                      {/^https?:\/\//.test(e.url)
                        ? <a href={e.url} target="_blank" rel="noopener noreferrer">{e.name}</a>
                        : e.name}
                    </td>
                    <td role="cell" className="sch-date">{dateRange(e.startDate, e.endDate, lang)}</td>
                    <td role="cell" className="sch-venue">{e.venue || '—'}</td>
                    <td role="cell" className="sch-level">
                      {e.level ? <span className="sch-badge">L{e.level}</span>
                        : e.category ? <span className="sch-badge sch-badge--category">{categoryLabel(e.category, lang)}</span>
                        : <span className="sch-none">—</span>}
                    </td>
                    <td role="cell" className="sch-deadline">
                      <span className="sch-label" aria-hidden="true">{t('schDeadline')}</span>
                      <Deadline event={e} today={today} />
                    </td>
                    <td role="cell" className={`sch-prospectus${e.prospectus ? '' : ' sch-prospectus--none'}`}>
                      {e.prospectus ? (
                        <a href={e.prospectus} target="_blank" rel="noopener noreferrer" aria-label={`${t('schProspectus')} PDF: ${e.name}`}>
                          <span aria-hidden="true">📄 </span><span className="sch-label">{t('schProspectus')}</span>PDF
                        </a>
                      ) : <span className="sch-none" title={t('schNoProspectus')} aria-label={t('schNoProspectus')}>—</span>}
                    </td>
                  </tr>
                ))}
              </Fragment>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}
