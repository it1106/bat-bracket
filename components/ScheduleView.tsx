'use client'

import { Fragment } from 'react'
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
  deadline: string | null
}

/** Deadlines this close (in days) are highlighted. */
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

const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000)

function Deadline({ deadline, today }: { deadline: string | null; today: string }) {
  const { lang, t } = useLanguage()
  if (!deadline) return <span className="sch-none" title={t('schNoDeadline')} aria-label={t('schNoDeadline')}>—</span>
  const left = daysBetween(today, deadline)
  const note = left < 0 ? t('schClosed')
    : left === 0 ? t('schLastDay')
    : left <= SOON_DAYS ? t('schDaysLeft').replace('{n}', String(left))
    : null
  return (
    <span className={left < 0 ? 'sch-closed' : undefined}>
      {dayMonth(deadline, lang)}
      {note && <span className={`sch-note${left >= 0 ? ' sch-note--soon' : ''}`}>{note}</span>}
    </span>
  )
}

/** Upcoming BAT tournaments: a table, whose rows become cards on a phone
 *  (globals.css). The explicit roles keep it a table for screen readers once
 *  CSS has changed its display. */
export default function ScheduleView({ events, today }: { events: ScheduleEvent[]; today: string }) {
  const { lang, t } = useLanguage()
  const months: Array<{ key: string; events: ScheduleEvent[] }> = []
  for (const e of events) {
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
      {events.length === 0 ? <div className="lb-empty">{t('schEmpty')}</div> : (
        <table className="sch-table" role="table">
          <thead role="rowgroup">
            <tr role="row">
              <th role="columnheader" scope="col">{t('schEvent')}</th>
              <th role="columnheader" scope="col">{t('schDate')}</th>
              <th role="columnheader" scope="col">{t('schLocation')}</th>
              <th role="columnheader" scope="col">{t('schLevel')}</th>
              <th role="columnheader" scope="col">{t('schDeadline')}</th>
            </tr>
          </thead>
          <tbody role="rowgroup">
            {months.map(m => (
              <Fragment key={m.key}>
                <tr role="row" className="sch-month">
                  <th role="rowheader" scope="rowgroup" colSpan={5}>{format(`${m.key}-01`, lang, { month: 'long', year: 'numeric' })}</th>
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
                      {e.level ? <span className="sch-badge">L{e.level}</span> : <span className="sch-none">—</span>}
                    </td>
                    <td role="cell" className="sch-deadline">
                      <span className="sch-label" aria-hidden="true">{t('schDeadline')}</span>
                      <Deadline deadline={e.deadline} today={today} />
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
