'use client'

// The top of /bmstats: a one-sentence summary, and one timeline where traffic,
// BAT failures, tournaments, outages and deploys line up. Past 30 days by
// day, or today by half hour. Times are Bangkok time.

import { useState } from 'react'
import { summarize } from '@/lib/bmstats-summary'

export interface TimelineTournament { name: string; provider: string; start: string; end: string | null }
export interface TimelineDeploy { at: string; commit: string; subject: string }
export interface TimelineOutage { start: string; end: string | null; failed: number }
export interface High { value: number; at: string }
export interface TimelineHighs { usersDay?: High; siteDay?: High; batDay?: High; batFailedDay?: High; bwfDay?: High; pagesDay?: High }

export interface TimelineHistoryRow { day: string; users?: number; site?: number; bat?: number; batFailed?: number; bwf?: number }

const num = (n: number) => n.toLocaleString('en-US')
const OFFSET_MS = 7 * 3_600_000
const DAY_MS = 86_400_000
const bkkDay = (ms: number) => new Date(ms + OFFSET_MS).toISOString().slice(0, 10)
const bkkMinute = (ms: number) => Math.floor(((ms + OFFSET_MS) % DAY_MS) / 60_000)
const clock = (ms: number) => new Date(ms).toLocaleTimeString('en-GB', { timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit' })
const shortDay = (day: string) => new Date(`${day}T12:00:00+07:00`).toLocaleDateString('en-GB', { timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short' })
/** "all-time 821 · 20 Oct": a daily all-time high and the day it was set. */
const allTime = (h: High | undefined) => (h ? [`all-time ${num(h.value)} · ${shortDay(bkkDay(Date.parse(h.at)))}`] : [])
const pct = (f: number) => `${(f * 100).toFixed(3)}%`
const plural = (n: number, one: string, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`
const slotLabel = (slot: number) => `${String(Math.floor(slot / 2)).padStart(2, '0')}:${slot % 2 ? '30' : '00'}`
const slotSpan = (slot: number) => `${slotLabel(slot)}–${slot === 47 ? '24:00' : slotLabel(slot + 1)}`

/** Outages at least this long are shaded through the lanes with their length. */
const BIG_OUTAGE_MIN = 20

// ── Summary ──────────────────────────────────────────────────────────────────

export function BmSummary(props: Parameters<typeof summarize>[0]) {
  const { tone, parts } = summarize(props)
  const color = tone === 'ok' ? 'var(--win-fg)' : tone === 'watch' ? 'var(--track-fg)' : 'var(--red)'
  return (
    <section className="bms-card bms-summary" aria-label="Summary">
      <span className="bms-dot" style={{ background: color }} aria-hidden="true" />
      <p className="bms-summary-text">
        {parts.map((p, i) => (typeof p === 'string' ? p : <b key={i}>{p.b}</b>))}
      </p>
    </section>
  )
}

// ── Timeline ─────────────────────────────────────────────────────────────────

interface Lane { name: string; notes: string[]; tone?: 'bat' | 'bwf' | 'fail'; values: number[]; height?: number }
interface Span { from: number; to: number; label: string; bwf: boolean }
/** at/to are fractions of the track width. `line` draws it through the lanes. */
interface Mark { at: number; to?: number; kind: 'deploy' | 'outage'; pin?: string; line?: boolean }

function Track({ lanes, spans, marks, columns, hovered, onHover, axis }: {
  lanes: Lane[]; spans: Span[]; marks: Mark[]; columns: number
  hovered: number | null; onHover: (i: number | null) => void; axis: string[]
}) {
  // Tournaments stack into rows so overlapping ones stay readable; a label
  // needs about 6.6px a character on a track some 1,400px wide.
  const rowEnds: number[] = []
  const placed = spans.map((sp) => {
    const labelEnd = Math.max(sp.to, sp.from + (sp.label.length * 6.6 + 24) / 1400)
    let row = rowEnds.findIndex((end) => end <= sp.from + 0.001)
    if (row < 0) { row = rowEnds.length; rowEnds.push(0) }
    rowEnds[row] = labelEnd
    return { ...sp, row, labelEnd }
  })
  const through = (
    <>
      {hovered !== null && <div className="bms-tl-hover" style={{ left: pct(hovered / columns), width: pct(1 / columns) }} />}
      {marks.filter((m) => m.line).map((m, i) => (
        <div
          key={i}
          className={`bms-tl-line bms-tl-line--${m.kind}`}
          style={{ left: pct(m.at), width: m.to !== undefined ? `max(3px, ${pct(m.to - m.at)})` : 0 }}
        />
      ))}
    </>
  )
  return (
    <div className="bms-tl" onMouseLeave={() => onHover(null)}>
      <div className="bms-tl-name">Events<small>tournaments, deploys, outages</small></div>
      <div className="bms-tl-track">
        <div className="bms-tl-spans" style={{ height: Math.max(1, rowEnds.length) * 26 }}>
          {placed.map((sp, i) => (
            <div key={i}>
              <div className={`bms-tl-span${sp.bwf ? ' bms-tl-span--bwf' : ''}`} style={{ top: sp.row * 26 + 2, left: pct(sp.from), width: `calc(${pct(sp.to - sp.from)} - 3px)` }} />
              <span className="bms-tl-span-label" style={{ top: sp.row * 26 + 2, left: `calc(${pct(sp.from)} + 9px)`, maxWidth: `calc(${pct(Math.min(1, sp.labelEnd) - sp.from)} - 12px)` }} title={sp.label}>
                {sp.label}
              </span>
            </div>
          ))}
        </div>
        <div className="bms-tl-marks">
          {marks.map((m, i) => {
            const mid = m.to !== undefined ? (m.at + m.to) / 2 : m.at
            return m.pin
              ? <span key={i} className={`bms-tl-pin bms-tl-pin--${m.kind}`} style={{ left: pct(mid) }}>{m.pin}</span>
              : <span key={i} className={`bms-tl-tick bms-tl-tick--${m.kind}`} style={{ left: pct(mid) }} />
          })}
        </div>
      </div>
      {lanes.map((lane) => {
        const max = Math.max(1, ...lane.values)
        return (
          <div key={lane.name} className="bms-tl-lane">
            <div className="bms-tl-name">{lane.name}{lane.notes.map((n) => <small key={n}>{n}</small>)}</div>
            <div className={`bms-tl-track${lane.tone ? ` bms-tone-${lane.tone}` : ''}`}>
              <div className="bms-chart" style={{ height: lane.height ?? 100 }}>
                {lane.values.map((n, i) => (
                  <div
                    key={i}
                    className="bms-col"
                    onMouseEnter={() => onHover(i)}
                    onClick={() => onHover(i)}
                  >
                    <div className="bms-bar" style={{ height: n === 0 ? 0 : `max(2px, ${(n / max) * 100}%)` }} />
                  </div>
                ))}
              </div>
              {through}
            </div>
          </div>
        )
      })}
      <div />
      <div className="bms-chart-axis">{axis.map((a) => <span key={a}>{a}</span>)}</div>
    </div>
  )
}

function Legend() {
  return (
    <div className="bms-tl-legend" aria-hidden="true">
      <span><i className="bms-tl-key bms-tl-key--bat" />BAT tournament</span>
      <span><i className="bms-tl-key bms-tl-key--bwf" />BWF tournament</span>
      <span><i className="bms-tl-key bms-tl-key--deploy" />Deploy</span>
      <span><i className="bms-tl-key bms-tl-key--outage" />BAT down</span>
    </div>
  )
}

type Range = 'month' | 'today'

export function BmTimeline({ generatedAt, today, history, downMinutes, outages, deploys, tournaments, slots, totals, highs }: {
  generatedAt: string
  /** Today in Bangkok, YYYY-MM-DD. */
  today: string
  history: TimelineHistoryRow[]
  downMinutes: Record<string, number>
  outages: TimelineOutage[]
  deploys: TimelineDeploy[]
  tournaments: TimelineTournament[]
  /** Today's figures per half hour, 48 values each. */
  slots: { pages?: number[]; site?: number[]; bat?: number[]; bwf?: number[] }
  /** Today's totals, which may include requests from before the half hours
   *  were counted (a restart onto older code keeps the total, not the split). */
  totals: { pages?: number; site?: number; bat?: number; bwf?: number }
  /** Daily all-time highs, shown under each lane's name. */
  highs: TimelineHighs
}) {
  const [range, setRange] = useState<Range>('month')
  const [hovered, setHovered] = useState<number | null>(null)
  const pick = (r: Range) => { setRange(r); setHovered(null) }

  const deploysByDay = new Map<string, TimelineDeploy[]>()
  for (const d of deploys) {
    const day = bkkDay(Date.parse(d.at))
    deploysByDay.set(day, [...(deploysByDay.get(day) ?? []), d])
  }

  let track: React.ReactNode
  let readout: string
  if (range === 'month') {
    const days = Array.from({ length: 30 }, (_, i) => bkkDay(Date.parse(`${today}T12:00:00+07:00`) - (29 - i) * DAY_MS))
    const n = days.length
    const byDay = new Map(history.map((r) => [r.day, r]))
    const col = (day: string) => days.indexOf(day)
    const field = (f: keyof Omit<TimelineHistoryRow, 'day'>) => days.map((d) => byDay.get(d)?.[f] ?? 0)
    const users = field('users'), site = field('site'), bat = field('bat'), failed = field('batFailed'), bwfDay = field('bwf')
    // BWF was first counted per day on 12 Dec 2026; say so while that is inside the window.
    const bwfSince = days.find((d) => byDay.get(d)?.bwf !== undefined)
    const lanes: Lane[] = [
      { name: 'Users', notes: [`best in 30 days ${num(Math.max(...users))}`, ...allTime(highs.usersDay)], values: users },
      { name: 'Site requests', notes: [`best in 30 days ${num(Math.max(...site))}`, ...allTime(highs.siteDay)], values: site },
      { name: 'BAT upstream', notes: [`best in 30 days ${num(Math.max(...bat))}`, ...allTime(highs.batDay)], tone: 'bat', values: bat },
      { name: 'BAT upstream failed', notes: [`most in 30 days ${num(Math.max(...failed))}`, ...allTime(highs.batFailedDay)], tone: 'fail', values: failed },
      {
        name: 'BWF upstream',
        notes: [
          bwfSince && bwfSince !== days[0] ? `counted since ${shortDay(bwfSince)}` : `best in 30 days ${num(Math.max(...bwfDay))}`,
          ...allTime(highs.bwfDay),
        ],
        tone: 'bwf', values: bwfDay,
      },
    ]
    const spans: Span[] = tournaments.map((t) => {
      const a = Math.max(0, col(t.start) < 0 ? 0 : col(t.start))
      const last = t.end ?? t.start
      const b = last > today ? n - 1 : Math.max(a, col(last))
      return { from: a / n, to: (b + 1) / n, label: t.name, bwf: t.provider === 'bwf' }
    })
    const marks: Mark[] = []
    for (const day of days) {
      const i = col(day)
      const min = downMinutes[day] ?? 0
      if (min >= BIG_OUTAGE_MIN) marks.push({ at: (i + 0.1) / n, to: (i + 0.9) / n, kind: 'outage', pin: `${num(min)} min`, line: true })
      // A day with both a short outage and a deploy shows the two ticks side
      // by side, outage on the left; alone, a tick sits mid-day.
      const both = min > 0 && min < BIG_OUTAGE_MIN && deploysByDay.has(day)
      if (min > 0 && min < BIG_OUTAGE_MIN) marks.push({ at: (i + (both ? 0.3 : 0.5)) / n, kind: 'outage' })
      if (deploysByDay.has(day)) marks.push({ at: (i + (both ? 0.7 : 0.5)) / n, kind: 'deploy' })
    }
    // Pins on neighbouring days would overlap: keep the longer outage's.
    for (const m of marks) {
      if (!m.pin) continue
      const near = marks.find((o) => o !== m && o.pin && Math.abs(o.at - m.at) < 1.5 / n)
      if (near && parseInt(near.pin!.replace(/,/g, ''), 10) > parseInt(m.pin.replace(/,/g, ''), 10)) m.pin = undefined
    }
    if (hovered === null) {
      const peak = bat.indexOf(Math.max(...bat))
      readout = `Past 30 days by day · busiest for BAT upstream: ${num(bat[peak])} on ${shortDay(days[peak])}`
    } else {
      const day = days[hovered]
      const bits = [
        plural(users[hovered], 'user'), `${num(site[hovered])} site requests`,
        `${num(bat[hovered])} BAT upstream`, `${num(failed[hovered])} failed`,
        ...(byDay.get(day)?.bwf !== undefined ? [`${num(bwfDay[hovered])} BWF upstream`] : []),
      ]
      if (downMinutes[day]) bits.push(`BAT down ${num(downMinutes[day])} min`)
      const dep = deploysByDay.get(day)
      if (dep) bits.push(plural(dep.length, 'deploy'))
      for (const t of tournaments) if (t.start === day) bits.push(`${t.name} starts`)
      readout = `${shortDay(day)} — ${bits.join(' · ')}`
    }
    track = <Track lanes={lanes} spans={spans} marks={marks} columns={n} hovered={hovered} onHover={setHovered} axis={[shortDay(days[0]), shortDay(days[15]), shortDay(days[29])]} />
  } else {
    const blank = new Array(48).fill(0)
    const pages = slots.pages ?? blank, site = slots.site ?? blank, bat = slots.bat ?? blank, bwf = slots.bwf ?? blank
    const sum = (a: number[]) => a.reduce((x, y) => x + y, 0)
    const lanes: Lane[] = [
      { name: 'Page loads', notes: [`${num(totals.pages ?? sum(pages))} today`, ...allTime(highs.pagesDay)], values: pages },
      { name: 'Site requests', notes: [`${num(totals.site ?? sum(site))} today`, ...allTime(highs.siteDay)], values: site },
      { name: 'BAT upstream', notes: [`${num(totals.bat ?? sum(bat))} today`, ...allTime(highs.batDay)], tone: 'bat', values: bat },
      { name: 'BWF upstream', notes: [`${num(totals.bwf ?? sum(bwf))} today`, ...allTime(highs.bwfDay)], tone: 'bwf', values: bwf },
    ]
    const dayN = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS) + 1
    const live = tournaments.filter((t) => t.start <= today && (t.end ?? t.start) >= today)
    const spans: Span[] = live.map((t) => ({
      from: 0, to: 1, bwf: t.provider === 'bwf',
      label: `${t.name} · day ${dayN(t.start, today)}${t.end ? ` of ${dayN(t.start, t.end)}` : ''}`,
    }))
    const marks: Mark[] = []
    const todays = (deploysByDay.get(today) ?? []).map((d) => Date.parse(d.at)).sort((a, b) => a - b)
    for (const at of todays) marks.push({ at: bkkMinute(at) / 1440, kind: 'deploy', line: true })
    if (todays.length) {
      const a = todays[0], b = todays[todays.length - 1]
      marks.push({ at: (bkkMinute(a) + bkkMinute(b)) / 2880, kind: 'deploy', pin: todays.length === 1 ? `deploy ${clock(a)}` : `${todays.length} deploys ${clock(a)}–${clock(b)}` })
    }
    const nowMs = Date.parse(generatedAt)
    for (const o of outages) {
      const start = Date.parse(o.start), end = o.end ? Date.parse(o.end) : nowMs
      if (bkkDay(end) !== today && bkkDay(start) !== today) continue
      const from = bkkDay(start) === today ? bkkMinute(start) : 0
      const to = bkkDay(end) === today ? bkkMinute(end) : 1440
      const min = Math.max(1, Math.round((end - start) / 60_000))
      marks.push({ at: from / 1440, to: Math.max(to, from + 1) / 1440, kind: 'outage', line: true, pin: min >= BIG_OUTAGE_MIN ? `${num(min)} min` : undefined })
    }
    const nowSlot = Math.floor(bkkMinute(nowMs) / 30)
    if (hovered === null) {
      const peak = bat.indexOf(Math.max(...bat))
      readout = `Today by half hour · busiest for BAT upstream: ${slotSpan(peak)}, ${num(bat[peak])}`
    } else if (hovered > nowSlot) {
      readout = `${slotSpan(hovered)} — still to come`
    } else {
      const bits = [
        `${num(pages[hovered])} page loads`, `${num(site[hovered])} site requests`,
        `${num(bat[hovered])} BAT upstream`, `${num(bwf[hovered])} BWF upstream`,
      ]
      const dep = todays.filter((t) => Math.floor(bkkMinute(t) / 30) === hovered)
      if (dep.length) bits.push(dep.map((t) => `deploy ${clock(t)}`).join(', '))
      readout = `${slotSpan(hovered)}${hovered === nowSlot ? ' so far' : ''} — ${bits.join(' · ')}`
    }
    track = <Track lanes={lanes} spans={spans} marks={marks} columns={48} hovered={hovered} onHover={setHovered} axis={['00:00', '06:00', '12:00', '18:00', '24:00']} />
  }

  return (
    <section className="bms-card" aria-label="Timeline">
      <div className="bms-card-head">
        <h2 className="bms-card-title">Timeline · {range === 'month' ? 'past 30 days' : 'today, per 30 minutes'}</h2>
        <div className="bms-tl-head-right">
          <Legend />
          <div className="pp-time-tabs" role="tablist" aria-label="Range">
            {([['today', 'Today'], ['month', '30 days']] as const).map(([r, label]) => (
              <button key={r} type="button" role="tab" aria-selected={range === r} className={`pp-time-tab${range === r ? ' active' : ''}`} onClick={() => pick(r)}>
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="bms-chart-readout bms-tl-readout" aria-live="off">{readout}</div>
      {track}
    </section>
  )
}
