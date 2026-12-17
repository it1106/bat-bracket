'use client'

import { Fragment, useRef, useState, type TouchEvent } from 'react'
import SubpageHeader from '@/components/SubpageHeader'
import { useLanguage } from '@/lib/LanguageContext'
import type { Lang } from '@/lib/i18n'
import type { EventCategory } from '@/lib/upcoming/list'

export interface ScheduleEvent {
  name: string
  /** ISO dates. */
  startDate: string
  endDate: string
  venue: string
  url: string
  level: number | null
  /** Shown in place of a missing level. */
  category: EventCategory | null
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
const monthLabel = (month: string, lang: Lang) => format(`${month}-01`, lang, { month: 'long', year: 'numeric' })

/** "5 – 11 Jan", "27 Nov – 2 Dec" or "5 Jan". */
export function dateRange(start: string, end: string, lang: Lang): string {
  if (start === end) return dayMonth(start, lang)
  const from = start.slice(0, 7) === end.slice(0, 7) ? String(Number(start.slice(8))) : dayMonth(start, lang)
  return `${from} – ${dayMonth(end, lang)}`
}

/** Level filter: a level, a category, or 'none' for events with neither yet. */
type LevelFilter = number | EventCategory | 'none' | null

const CATEGORIES: EventCategory[] = ['BWF', 'BWF Jr.', 'Others']
const filterOf = (e: ScheduleEvent): Exclude<LevelFilter, null> => e.level ?? e.category ?? 'none'
const categoryLabel = (category: EventCategory, lang: Lang) => (category === 'Others' && lang === 'th' ? 'อื่นๆ' : category)
const eventColor = (filter: Exclude<LevelFilter, null>) => typeof filter === 'number' ? 'BAT' : filter
const levelLabel = (filter: Exclude<LevelFilter, null>, lang: Lang, noLevel: string) =>
  filter === 'none' ? noLevel : typeof filter === 'number' ? `L${filter}` : categoryLabel(filter, lang)

/** Events whose name holds every word typed, in any order, at the chosen level. */
export function filterEvents(events: ScheduleEvent[], query: string, level: LevelFilter): ScheduleEvent[] {
  const words = query.normalize('NFC').toLowerCase().split(/\s+/).filter(Boolean)
  return events.filter(e => {
    if (level !== null && filterOf(e) !== level) return false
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

const isoDate = (date: Date) => date.toISOString().slice(0, 10)
const eventKey = (event: ScheduleEvent) => JSON.stringify([event.url, event.startDate, event.endDate, event.name])

function moveMonth(month: string, offset: number): string {
  const date = new Date(`${month}-01T00:00:00Z`)
  date.setUTCMonth(date.getUTCMonth() + offset)
  return isoDate(date).slice(0, 7)
}

function EventName({ event, label }: { event: ScheduleEvent; label?: string }) {
  return /^https?:\/\//.test(event.url)
    ? <a href={event.url} target="_blank" rel="noopener noreferrer" aria-label={label}>{event.name}</a>
    : <span>{event.name}</span>
}

function ScheduleCalendar({ events, today, lastMonth, month, onMonthChange }: {
  events: ScheduleEvent[]
  today: string
  lastMonth: string
  month: string
  onMonthChange: (month: string) => void
}) {
  const { lang, t } = useLanguage()
  const swipeStart = useRef<{ id: number; x: number; y: number } | null>(null)
  const currentMonth = today.slice(0, 7)
  const canGoBack = month > currentMonth
  const canGoForward = month < lastMonth
  const firstDay = `${month}-01`
  const nextFirstDay = `${moveMonth(month, 1)}-01`
  const monthEvents = events.filter(event => event.startDate < nextFirstDay && event.endDate >= firstDay)
  const cursor = new Date(`${firstDay}T00:00:00Z`)
  cursor.setUTCDate(1 - (cursor.getUTCDay() + 6) % 7)
  const weeks: string[][] = []
  while (isoDate(cursor) < nextFirstDay) {
    weeks.push(Array.from({ length: 7 }, () => {
      const date = isoDate(cursor)
      cursor.setUTCDate(cursor.getUTCDate() + 1)
      return date
    }))
  }

  function startSwipe(event: TouchEvent<HTMLDivElement>) {
    const touch = event.touches[0]
    swipeStart.current = event.touches.length === 1
      ? { id: touch.identifier, x: touch.clientX, y: touch.clientY }
      : null
  }

  function endSwipe(event: TouchEvent<HTMLDivElement>) {
    const start = swipeStart.current
    swipeStart.current = null
    if (!start || event.touches.length > 0) return
    const touch = Array.from(event.changedTouches).find(item => item.identifier === start.id)
    if (!touch) return
    const distance = touch.clientX - start.x
    const vertical = Math.abs(touch.clientY - start.y)
    if (Math.abs(distance) < 56 || Math.abs(distance) <= vertical * 1.5) return

    // A swipe starting on an event must not also open its link.
    event.preventDefault()
    if (distance < 0 && canGoForward) onMonthChange(moveMonth(month, 1))
    if (distance > 0 && canGoBack) onMonthChange(moveMonth(month, -1))
  }

  return (
    <section className="sch-calendar" aria-labelledby="sch-calendar-month">
      <div className="sch-cal-toolbar">
        <h2 id="sch-calendar-month" aria-live="polite">{monthLabel(month, lang)}</h2>
        <div className="sch-cal-nav">
          <button type="button" className="lb-tab" onClick={() => onMonthChange(currentMonth)}>{t('schToday')}</button>
          <button type="button" className="lb-tab sch-cal-arrow" aria-label={t('schPreviousMonth')}
            disabled={!canGoBack} onClick={() => onMonthChange(moveMonth(month, -1))}>
            <span aria-hidden="true">‹</span>
          </button>
          <button type="button" className="lb-tab sch-cal-arrow" aria-label={t('schNextMonth')}
            disabled={!canGoForward} onClick={() => onMonthChange(moveMonth(month, 1))}>
            <span aria-hidden="true">›</span>
          </button>
        </div>
      </div>
      <div className="sch-cal-grid" onTouchStart={startSwipe} onTouchEnd={endSwipe}
        onTouchCancel={() => { swipeStart.current = null }}>
        <div className="sch-cal-weekdays" aria-hidden="true">
          {weeks[0].map(date => <span key={date}>{format(date, lang, { weekday: 'short' })}</span>)}
        </div>
        {weeks.map(week => {
          const laneEnds: number[] = []
          const bars = monthEvents.flatMap(event => {
            const start = Math.max(0, daysBetween(week[0], firstDay), daysBetween(week[0], event.startDate))
            const end = Math.min(6, daysBetween(week[0], nextFirstDay) - 1, daysBetween(week[0], event.endDate))
            if (start > end) return []
            const availableLane = laneEnds.findIndex(last => last < start)
            const lane = availableLane === -1 ? laneEnds.length : availableLane
            laneEnds[lane] = end
            return [{ event, start, end, lane }]
          })
          return (
            <div className="sch-cal-week" key={week[0]}
              style={{ gridTemplateRows: `var(--sch-cal-date-row) ${'auto '.repeat(laneEnds.length)}1fr` }}>
              {week.map((date, day) => (
                <div key={date} className="sch-cal-day" style={{ gridColumn: day + 1 }}
                  data-outside={date.slice(0, 7) !== month} data-weekend={day >= 5}>
                  <time dateTime={date} aria-current={date === today ? 'date' : undefined}
                    aria-label={format(date, lang, { dateStyle: 'full' })}>{Number(date.slice(8))}</time>
                </div>
              ))}
              {bars.map(({ event, start, end, lane }) => {
                const filter = filterOf(event)
                const description = `${event.name} · ${levelLabel(filter, lang, t('schNoLevel'))} · ${dateRange(event.startDate, event.endDate, lang)}`
                return (
                  <div className="sch-cal-event" key={eventKey(event)}
                    style={{ gridColumn: `${start + 1} / ${end + 2}`, gridRow: lane + 2 }}
                    data-event-color={eventColor(filter)}
                    data-continues-before={week[start] > event.startDate}
                    data-continues-after={week[end] < event.endDate}
                    title={description}>
                    <EventName event={event} label={description} />
                  </div>
                )
              })}
            </div>
          )
        })}
      </div>
      {monthEvents.length === 0 && events.length > 0 && <p className="sch-cal-empty" role="status">{t('schEmptyMonth')}</p>}
      {monthEvents.length > 0 && (
        <ul className="sch-cal-agenda" aria-label={t('schMonthEvents')}>
          {monthEvents.map(event => {
            const filter = filterOf(event)
            return (
              <li key={eventKey(event)}>
                <div className="sch-cal-meta">
                  <span className="sch-cal-range">{dateRange(event.startDate, event.endDate, lang)}</span>
                  <span className="sch-cal-category" data-event-color={eventColor(filter)}>
                    {levelLabel(filter, lang, t('schNoLevel'))}
                  </span>
                </div>
                <div className="sch-name"><EventName event={event} /></div>
                {event.venue && <div className="sch-venue">{event.venue}</div>}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

/** Upcoming BAT tournaments: a table, whose rows become cards on a phone
 *  (globals.css). The explicit roles keep it a table for screen readers once
 *  CSS has changed its display. */
export default function ScheduleView({ events, today }: { events: ScheduleEvent[]; today: string }) {
  const { lang, t } = useLanguage()
  const [query, setQuery] = useState('')
  const [level, setLevel] = useState<LevelFilter>(null)
  const [view, setView] = useState<'list' | 'calendar'>('list')
  const [month, setMonth] = useState(today.slice(0, 7))
  const shown = filterEvents(events, query, level)
  const lastMonth = events.reduce((last, event) => {
    const endMonth = event.endDate.slice(0, 7)
    return endMonth > last ? endMonth : last
  }, today.slice(0, 7))
  const levels: LevelFilter[] = [
    null,
    ...Array.from(new Set(events.map(e => e.level).filter((l): l is number => l !== null))).sort((a, b) => a - b),
    ...CATEGORIES.filter(c => events.some(e => filterOf(e) === c)),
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
      <div className="sch-view" role="group" aria-label={t('schView')}>
        <button type="button" className={`lb-tab${view === 'list' ? ' lb-active' : ''}`}
          aria-pressed={view === 'list'} onClick={() => setView('list')}>{t('schListView')}</button>
        <button type="button" className={`lb-tab${view === 'calendar' ? ' lb-active' : ''}`}
          aria-pressed={view === 'calendar'} onClick={() => setView('calendar')}>{t('schCalendarView')}</button>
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
              <button key={l ?? 'all'} type="button" aria-pressed={level === l}
                className={`lb-tab${level === l ? ' lb-active' : ''}`} onClick={() => setLevel(l)}>
                {view === 'calendar' && l !== null && (
                  <span className="sch-cal-swatch" data-event-color={eventColor(l)} aria-hidden="true" />
                )}
                {l === null ? t('schAllLevels') : levelLabel(l, lang, t('schNoLevel'))}
              </button>
            ))}
          </div>
        </div>
      )}
      <div role="status" className={events.length > 0 && shown.length === 0 ? 'lb-empty' : undefined}>
        {events.length > 0 && shown.length === 0 && t('schNoMatch')}
      </div>
      {events.length === 0 && <div className="lb-empty">{t('schEmpty')}</div>}
      {view === 'calendar' ? (
        <ScheduleCalendar events={shown} today={today} lastMonth={lastMonth} month={month} onMonthChange={setMonth} />
      ) : shown.length > 0 && (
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
                  <th role="rowheader" scope="rowgroup" colSpan={6}>{monthLabel(m.key, lang)}</th>
                </tr>
                {m.events.map(e => (
                  <tr role="row" key={eventKey(e)} className="sch-row">
                    <td role="cell" className="sch-name">
                      <EventName event={e} />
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
