'use client'

// The /bmstats status page: host CPU, memory and disk, the worker process,
// requests to the BAT server (today and the past 60 minutes) and visitors.
// Polls /api/bmstats; all times are shown in Bangkok time. The figures need a
// logged-in session, so a 401 from the API swaps the page for the login form.

import { useCallback, useEffect, useState } from 'react'
import { setSearchAliases } from '@/lib/searchAliases'
import { MAX_ANNOUNCEMENT } from '@/lib/announcements'
import CountryDonut from '@/components/CountryDonut'
import PlatformDonut from '@/components/PlatformDonut'
import { useTheme } from '@/lib/ThemeContext'

const REFRESH_MS = 10_000

interface Status {
  generatedAt: string
  cpu: { percent: number; cores: number; load: [number, number, number] }
  memory: { totalBytes: number; usedBytes: number }
  disk: { totalBytes: number; usedBytes: number } | null
  worker: {
    pid: number
    node: string
    startedAt: string
    uptimeSeconds: number
    rssBytes: number
    peakRssBytes: number
    heapUsedBytes: number
    heapLimitBytes?: number
  }
  bat: {
    day: string
    today: number
    failedToday: number
    startsToday: number
    byKind: Array<{ kind: string; count: number }>
    lastHour: number
    perMinute: number[]
    perHalfHour?: number[]
  }
  pages?: {
    day: string
    today: number
    byKind: Array<{ kind: string; count: number }>
    lastHour: number
    perMinute: number[]
  }
  highs?: Partial<Record<HighKey, { value: number; at: string }>>
  history?: Array<{ day: string; users?: number; peak?: number; pages?: number; site?: number; bat?: number; batFailed?: number; bwf?: number }>
  latency?: { count: number; medianMs: number | null; p95Ms: number | null; maxMs: number | null; slow: number }
  restarts?: {
    starts: number
    reloads: number
    memory: number
    crashes: number
    last: { at: string; reason: 'reload' | 'memory' | 'crash' } | null
    events?: Array<{ at: string; reason: 'reload' | 'memory' | 'crash'; detail: string }>
  } | null
  memoryLimitBytes?: number | null
  playerCache?: { writesToday: number; failedToday: number }
  push?: {
    sentToday: number
    failedToday: number
    goneToday: number
    devices?: Array<{
      id: string
      service: string
      os: string
      lang: string
      createdAt: string
      lastSeenAt: string
      follows: Array<{
        kind: 'player' | 'club'
        name: string
        playerId?: string
        scope?: 'tournament' | 'everywhere'
        tier?: 'full' | 'result'
        tournamentId: string
        tournamentName: string
        addedAt: string
      }>
      site?: boolean
    }>
    deviceTotal?: number
    recentSends?: Array<{
      at: string
      device: string
      stage: 'soon' | 'playing' | 'result' | 'tournament' | 'bracket' | 'schedule'
      result: 'ok' | 'gone' | 'failed'
      draw: string
      round: string
      match: string
      via: string
    }>
  }
  site?: {
    count: number
    medianMs: number | null
    p95Ms: number | null
    slow: number
    errors: number
    today: number
    errorsToday: number
    byRoute: Array<{ route: string; today?: number; count: number; medianMs: number | null; p95Ms: number | null; errors: number }>
    countries?: Array<{ country: string; count: number }>
  }
  browser?: { processes: number; rssBytes: number; cpuPercent: number } | null
  bwf?: { today: number; failedToday: number; lastHour: number; perMinute?: number[]; perHalfHour?: number[] }
  bwfLatency?: { count: number; medianMs: number | null; p95Ms: number | null; maxMs: number | null; slow: number }
  outages?: {
    since: string | null
    current: { start: string; kind: OutageKind; detail: string; failed: number } | null
    recent: Array<{ start: string; end: string | null; kind: OutageKind; detail: string; failed: number }>
    downMinutes: Record<string, number>
  }
  diskEntries?: Array<{ name: string; bytes: number }>
  visitors: {
    online: number
    peak: number
    peakAt: string | null
    users: number
    countries?: Array<{ country: string; count: number }>
    platforms?: Array<{ platform: string; count: number }>
    onlineIds?: Array<{ id: string; lastSeenAt: string; platform?: string }>
  }
}

type HighKey = 'batDay' | 'batHour' | 'batFailedDay' | 'bwfDay' | 'bwfHour' | 'bwfFailedDay' | 'pagesDay' | 'pagesHour' | 'peakOnline' | 'usersDay' | 'diskUsed'

const num = (n: number) => n.toLocaleString('en-US')

// Enough to see the morning's alerts without the card running away.
const RECENT_SENDS_SHOWN = 25

/** "3 Oct 2026", or "3 Oct 2026, 16:52" for figures reached at a moment. */
function dateOf(iso: string, withTime: boolean): string {
  const date = new Date(iso).toLocaleDateString('en-GB', {
    timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', year: 'numeric',
  })
  return withTime ? `${date}, ${clock(iso)}` : date
}

/** The Bangkok calendar day (YYYY-MM-DD) of a moment. */
function dayOfBangkok(iso: string): string {
  return new Date(new Date(iso).getTime() + 7 * 3600_000).toISOString().slice(0, 10)
}

function bytes(n: number): string {
  const gb = n / 1024 ** 3
  return gb >= 1 ? `${gb.toFixed(gb >= 10 ? 0 : 1)} GB` : `${Math.round(n / 1024 ** 2)} MB`
}

/** "850 ms" or "2.1 s". */
function millis(ms: number | null): string {
  if (ms === null) return '–'
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`
}

type OutageKind = 'error' | 'blocked' | 'unreachable'
// What each kind of BAT outage looked like from here.
const OUTAGE_LABEL: Record<OutageKind, string> = {
  error: 'BAT answered with errors',
  blocked: 'BAT refused our requests',
  unreachable: 'No answer from BAT',
}

const RESTART_REASON = { reload: 'deploy or reload', memory: 'memory limit', crash: 'crash' } as const
// What each kind of start is called in the list of today's starts, and what
// it means. A planned one reads green; one nobody asked for reads red.
const RESTART_LABEL = {
  reload: { title: 'Planned restart', meaning: 'a deploy or a manual reload' },
  memory: { title: 'Memory limit', meaning: 'PM2 replaced the worker for using too much memory' },
  crash: { title: 'Crash', meaning: 'the worker stopped on its own' },
} as const

function duration(seconds: number): string {
  const d = Math.floor(seconds / 86400)
  const h = Math.floor((seconds % 86400) / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  if (d > 0) return `${d}d ${h}h`
  if (h > 0) return `${h}h ${m}m`
  return m > 0 ? `${m}m` : `${seconds}s`
}

function clock(iso: string | number, withSeconds = false): string {
  return new Date(iso).toLocaleTimeString('en-GB', {
    timeZone: 'Asia/Bangkok',
    hour: '2-digit',
    minute: '2-digit',
    ...(withSeconds && { second: '2-digit' }),
  })
}

function ago(nowIso: string, thenIso: string): string {
  const seconds = Math.max(0, Math.round((new Date(nowIso).getTime() - new Date(thenIso).getTime()) / 1000))
  return seconds < 60 ? `${seconds}s ago` : `${Math.floor(seconds / 60)}m ${seconds % 60}s ago`
}

// Status is carried by the word, not only the colour.
function level(percent: number): { label: string; color: string } {
  if (percent >= 90) return { label: 'Critical', color: 'var(--red)' }
  if (percent >= 75) return { label: 'High', color: 'var(--track-fg)' }
  return { label: 'OK', color: 'var(--win-fg)' }
}

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="bms-card">
      <h2 className="bms-card-title">{title}</h2>
      {children}
    </section>
  )
}

function Meter({ label, percent, detail }: { label: string; percent: number; detail: string }) {
  const { label: state, color } = level(percent)
  return (
    <div className="bms-meter">
      <div className="bms-meter-head">
        <span className="bms-meter-label">{label}</span>
        <span className="bms-meter-state">
          <span className="bms-dot" style={{ background: color }} aria-hidden="true" />
          {state}
        </span>
      </div>
      <div className="bms-meter-value">{Math.round(percent)}%</div>
      <div
        className="bms-track"
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(percent)}
      >
        <div className="bms-fill" style={{ width: `${Math.min(100, percent)}%`, background: color }} />
      </div>
      <div className="bms-note">{detail}</div>
    </div>
  )
}

function Tile({ label, value, note, high, highWithTime = false }: {
  label: string
  value: string
  note?: string
  /** The all-time high for this figure, if one has been recorded. */
  high?: { value: number; at: string }
  highWithTime?: boolean
}) {
  return (
    <div className="bms-tile">
      <div className="bms-tile-label">{label}</div>
      <div className="bms-tile-value">{value}</div>
      {note && <div className="bms-note">{note}</div>}
      {high && (
        <div className="bms-high">
          All-time high <b>{num(high.value)}</b> · {dateOf(high.at, highWithTime)}
        </div>
      )}
    </div>
  )
}

function MinuteChart({ perMinute, generatedAt, noun, label }: {
  perMinute: number[]
  generatedAt: string
  /** What one unit is, singular: "request", "page load". */
  noun: string
  /** What the chart shows, for screen readers. */
  label: string
}) {
  const [hovered, setHovered] = useState<number | null>(null)
  const max = Math.max(1, ...perMinute)
  const end = new Date(generatedAt).getTime()
  const minuteAt = (i: number) => clock(end - (perMinute.length - 1 - i) * 60_000)
  const peakIndex = perMinute.indexOf(Math.max(...perMinute))
  const readout = hovered === null
    ? `Busiest minute: ${num(perMinute[peakIndex])} at ${minuteAt(peakIndex)}`
    : `${minuteAt(hovered)} — ${num(perMinute[hovered])} ${noun}${perMinute[hovered] === 1 ? '' : 's'}`
  return (
    <div>
      <div className="bms-chart-readout" aria-live="off">{readout}</div>
      <div
        className="bms-chart"
        role="img"
        aria-label={`${label} per minute over the past 60 minutes. ${readout}.`}
        onMouseLeave={() => setHovered(null)}
      >
        <span className="bms-chart-max">{num(max)}</span>
        {perMinute.map((n, i) => (
          <div
            key={i}
            className={`bms-col${hovered === i ? ' bms-col--on' : ''}`}
            onMouseEnter={() => setHovered(i)}
            onClick={() => setHovered(i)}
          >
            <div className="bms-bar" style={{ height: n === 0 ? 0 : `max(2px, ${(n / max) * 100}%)` }} />
          </div>
        ))}
      </div>
      <div className="bms-chart-axis">
        <span>{minuteAt(0)}</span>
        <span>{minuteAt(Math.floor(perMinute.length / 2))}</span>
        <span>{minuteAt(perMinute.length - 1)}</span>
      </div>
    </div>
  )
}

// The announcement shown to visitors as a one-time popup. Saved on the server;
// the text's id is derived from the text, so editing it here shows the popup
// again to everyone, and an empty box turns it off.
export function AnnouncementEditor() {
  const [saved, setSaved] = useState<{ text: string; id: string; updatedAt: number } | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const apply = async (res: Response) => {
    const data = (await res.json().catch(() => null)) as
      | { announcement?: { text: string; id: string; updatedAt: number } | null; error?: string }
      | null
    if (res.ok && data && 'announcement' in data) {
      const next = data.announcement ?? null
      setSaved(next)
      setText(next?.text ?? '')
      setLoaded(true)
      setError(null)
      return true
    }
    setError(data?.error ?? 'Could not save. Try again.')
    return false
  }

  useEffect(() => {
    fetch('/api/bmstats/announcement', { cache: 'no-store' })
      .then(apply)
      .catch(() => setError('Could not load the announcement.'))
  }, [])

  const post = async (value: string) => {
    if (busy) return
    setBusy(true)
    try {
      await apply(await fetch('/api/bmstats/announcement', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: value }),
      }))
    } catch {
      setError('Could not reach the server. Try again.')
    } finally {
      setBusy(false)
    }
  }

  const unchanged = text === (saved?.text ?? '')
  return (
    <Card title="Announcement">
      <p className="bms-note">
        Visitors see this once as a popup and click OK. Change the text and everyone sees it again,
        including people who already closed the old one. Empty the box to turn the popup off.
        Changes reach visitors the next time they load a page.
      </p>
      <p className="bms-note">
        {!loaded
          ? 'Loading…'
          : saved
            ? `On — last changed ${dateOf(new Date(saved.updatedAt).toISOString(), true)}`
            : 'Off — no popup is shown.'}
      </p>
      <textarea
        className="bms-announcement-textarea"
        aria-label="Announcement text"
        rows={4}
        maxLength={MAX_ANNOUNCEMENT}
        placeholder="e.g. 🎉 ฟีเจอร์ใหม่ : …"
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <p className="bms-note">{text.trim().length} / {MAX_ANNOUNCEMENT}</p>
      <div className="bms-alias-form">
        <button
          className="bms-login-button"
          type="button"
          disabled={busy || !loaded || unchanged}
          onClick={() => post(text)}
        >
          Save
        </button>
        <button
          className="bms-logout"
          type="button"
          disabled={busy || !loaded || !saved}
          onClick={() => { setText(''); post('') }}
        >
          Clear
        </button>
      </div>
      {error && <p className="bms-login-error" role="alert">{error}</p>}
    </Card>
  )
}

// Short names visitors can type in the search box, each standing for a longer
// name: typing "ren" also finds "รวิณ". Saved on the server; every visitor's
// search picks the list up on their next page load.
function AliasEditor() {
  const [aliases, setAliases] = useState<Record<string, string> | null>(null)
  const [key, setKey] = useState('')
  const [value, setValue] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const apply = async (res: Response) => {
    const data = (await res.json().catch(() => null)) as { aliases?: Record<string, string>; error?: string } | null
    if (res.ok && data?.aliases) {
      setAliases(data.aliases)
      setSearchAliases(data.aliases)
      setError(null)
      return true
    }
    setError(data?.error ?? 'Could not save. Try again.')
    return false
  }

  useEffect(() => {
    fetch('/api/bmstats/aliases', { cache: 'no-store' }).then(apply).catch(() => setError('Could not load the aliases.'))
  }, [])

  const add = async (e: React.FormEvent) => {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    try {
      const res = await fetch('/api/bmstats/aliases', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key, value }),
      })
      if (await apply(res)) {
        setKey('')
        setValue('')
      }
    } catch {
      setError('Could not reach the server. Try again.')
    } finally {
      setBusy(false)
    }
  }

  const remove = async (k: string) => {
    if (busy) return
    setBusy(true)
    try {
      await apply(await fetch(`/api/bmstats/aliases?key=${encodeURIComponent(k)}`, { method: 'DELETE' }))
    } catch {
      setError('Could not reach the server. Try again.')
    } finally {
      setBusy(false)
    }
  }

  const rows = aliases ? Object.entries(aliases).sort(([a], [b]) => a.localeCompare(b)) : []
  return (
    <Card title="Search aliases">
      <p className="bms-note">
        Typing the short name in the search box also finds the full name. Typing just the first letters works too
        (2 or more). Changes reach visitors the next time they load the page.
      </p>
      {aliases && (
        rows.length === 0 ? (
          <p className="bms-note">No aliases yet.</p>
        ) : (
          <table className="bms-table bms-alias-table">
            <thead>
              <tr>
                <th scope="col" className="bms-th">Short name</th>
                <th scope="col" className="bms-th">Finds</th>
                <td />
              </tr>
            </thead>
            <tbody>
              {rows.map(([k, v]) => (
                <tr key={k}>
                  <th scope="row">{k}</th>
                  <td className="bms-alias-value">{v}</td>
                  <td>
                    <button type="button" className="bms-logout" disabled={busy} onClick={() => remove(k)} aria-label={`Remove ${k}`}>
                      Remove
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )
      )}
      <form className="bms-alias-form" onSubmit={add}>
        <input
          className="bms-login-input"
          aria-label="Short name"
          placeholder="Short name, e.g. ren"
          value={key}
          onChange={(e) => setKey(e.target.value)}
        />
        <span className="bms-alias-arrow" aria-hidden="true">→</span>
        <input
          className="bms-login-input"
          aria-label="Full name it finds"
          placeholder="Finds, e.g. รวิณ"
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
        <button className="bms-login-button" type="submit" disabled={busy || !key.trim() || !value.trim()}>
          Add
        </button>
      </form>
      {error && <p className="bms-login-error" role="alert">{error}</p>}
    </Card>
  )
}

// Light/dark switch, shared with the rest of the site (same saved choice).
// Both icons are rendered and CSS shows the right one, so the button is
// correct before React hydrates.
export function BmStatsThemeToggle() {
  const { toggleTheme } = useTheme()
  return (
    <button
      type="button"
      className="bms-logout bms-theme"
      onClick={toggleTheme}
      aria-label="Switch between light and dark mode"
      title="Light / dark mode"
    >
      <span className="bms-theme-to-dark" aria-hidden="true">🌙</span>
      <span className="bms-theme-to-light" aria-hidden="true">☀</span>
    </button>
  )
}

function LoginForm({ onLoggedIn }: { onLoggedIn: () => void }) {
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const res = await fetch('/api/bmstats/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      })
      if (res.ok) {
        onLoggedIn()
        return
      }
      setError(
        res.status === 401 ? 'Wrong password.'
          : res.status === 429 ? 'Too many wrong attempts. Wait a minute and try again.'
          : res.status === 503 ? 'No password has been set on the server.'
          : 'Could not log in. Try again.',
      )
    } catch {
      setError('Could not reach the server. Try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="bms-card bms-login" onSubmit={submit}>
      <h1 className="bms-title">Server status</h1>
      <label className="bms-login-label" htmlFor="bms-password">Password</label>
      <input
        id="bms-password"
        className="bms-login-input"
        type="password"
        autoComplete="current-password"
        autoFocus
        value={password}
        onChange={(e) => setPassword(e.target.value)}
      />
      {error && <p className="bms-login-error" role="alert">{error}</p>}
      <button className="bms-login-button" type="submit" disabled={busy || password.length === 0}>
        {busy ? 'Logging in…' : 'Log in'}
      </button>
    </form>
  )
}

type MoreSection = 'visitors' | 'site' | 'pages' | 'alerts' | 'history' | 'bat' | 'server'
type DayMetric = 'requests' | 'failed' | 'down'
const RECENT_OUTAGES_SHOWN = 3

/** The "?" button from /leaderboards: the explanation shows on hover, or on a
 *  tap for touch screens. */
function Help({ text }: { text: string }) {
  const [open, setOpen] = useState(false)
  return (
    <span className={`lb-help bms-help${open ? ' lb-help-open' : ''}`}>
      <button type="button" className="lb-help-btn" aria-label={text} aria-expanded={open} onClick={() => setOpen(!open)}>?</button>
      <span className="lb-help-tip" role="tooltip">{text}</span>
    </span>
  )
}

/** One system on the status card: its name and state on the left, figures on the right. */
function SystemRow({ name, state, color, help, children }: {
  name: string
  state: string
  color: string
  help?: string
  children: React.ReactNode
}) {
  return (
    <div className="bms-system">
      <div className="bms-system-name">
        <h2 className="bms-card-title">{name}{help && <Help text={help} />}</h2>
        <span className="bms-meter-state">
          <span className="bms-dot" style={{ background: color }} aria-hidden="true" />
          {state}
        </span>
      </div>
      <div className="bms-system-body">{children}</div>
    </div>
  )
}

/** Today's requests in each Bangkok half hour from midnight: 48 bars, the
 *  half hours still to come left empty, drawn like the per-minute charts. */
function DayChartBySlot({ perHalfHour, total, generatedAt, label }: {
  perHalfHour: number[]
  /** Today's total, to tell how many requests have no slot (counted before slots were). */
  total: number
  generatedAt: string
  label: string
}) {
  const [hovered, setHovered] = useState<number | null>(null)
  const max = Math.max(1, ...perHalfHour)
  const at = (slot: number) => `${String(Math.floor(slot / 2)).padStart(2, '0')}:${slot % 2 ? '30' : '00'}`
  const span = (slot: number) => `${at(slot)}–${slot === perHalfHour.length - 1 ? '24:00' : at(slot + 1)}`
  const [hh, mm] = clock(generatedAt).split(':').map(Number)
  const nowSlot = hh * 2 + (mm >= 30 ? 1 : 0)
  const peak = perHalfHour.indexOf(Math.max(...perHalfHour))
  const unsplit = Math.max(0, total - perHalfHour.reduce((sum, n) => sum + n, 0))
  const readout = hovered === null
    ? `Today, per 30 minutes · busiest ${span(peak)}: ${num(perHalfHour[peak])}${unsplit > 0 ? ` · ${num(unsplit)} earlier not split by time` : ''}`
    : hovered > nowSlot
      ? `${span(hovered)} — still to come`
      : `${span(hovered)} — ${num(perHalfHour[hovered])} request${perHalfHour[hovered] === 1 ? '' : 's'}${hovered === nowSlot ? ' so far' : ''}`
  return (
    <div>
      <div className="bms-chart-readout" aria-live="off">{readout}</div>
      <div className="bms-chart" role="img" aria-label={`${label} today, per 30 minutes. ${readout}.`} onMouseLeave={() => setHovered(null)}>
        <span className="bms-chart-max">{num(max)}</span>
        {perHalfHour.map((n, slot) => (
          <div
            key={slot}
            className={`bms-col${hovered === slot ? ' bms-col--on' : ''}`}
            onMouseEnter={() => setHovered(slot)}
            onClick={() => setHovered(slot)}
          >
            <div className="bms-bar" style={{ height: n === 0 ? 0 : `max(2px, ${(n / max) * 100}%)` }} />
          </div>
        ))}
      </div>
      <div className="bms-chart-axis">
        <span>00:00</span>
        <span>12:00</span>
        <span>24:00</span>
      </div>
    </div>
  )
}

/** One bar per day, oldest first, drawn like the per-minute charts. A day with
 *  no figure (not counted then) has no bar. */
/** A bar label short enough to sit over a narrow bar: 940, 17.2k, 1.3M. */
function compact(n: number): string {
  if (n < 1000) return String(n)
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0).replace(/\.0$/, '')}k`
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
}

function DayChart({ rows, label }: { rows: Array<{ day: string; value: number | undefined }>; label: string }) {
  const [hovered, setHovered] = useState<number | null>(null)
  const values = rows.map((r) => r.value ?? 0)
  const max = Math.max(1, ...values)
  const short = (day: string) => dateOf(`${day}T12:00:00+07:00`, false).replace(/ \d{4}$/, '')
  const peak = values.indexOf(Math.max(...values))
  const shown = hovered ?? peak
  const readout = hovered === null
    ? `Highest: ${num(values[peak])} on ${short(rows[peak].day)}`
    : `${short(rows[shown].day)} — ${rows[shown].value === undefined ? 'not counted' : num(rows[shown].value as number)}`
  return (
    <div>
      <div className="bms-chart-readout" aria-live="off">{readout}</div>
      <div className="bms-chart bms-chart--labelled" role="img" aria-label={`${label}. ${readout}.`} onMouseLeave={() => setHovered(null)}>
        {rows.map((r, i) => (
          <div
            key={r.day}
            className={`bms-col${hovered === i ? ' bms-col--on' : ''}`}
            onMouseEnter={() => setHovered(i)}
            onClick={() => setHovered(i)}
          >
            <div className="bms-bar" style={{ height: !r.value ? 0 : `max(2px, ${(r.value / max) * 100}%)` }}>
              {!!r.value && <span className="bms-bar-value" aria-hidden="true">{compact(r.value)}</span>}
            </div>
          </div>
        ))}
      </div>
      <div className="bms-chart-axis">
        <span>{short(rows[0].day)}</span>
        <span>{short(rows[Math.floor(rows.length / 2)].day)}</span>
        <span>{short(rows[rows.length - 1].day)}</span>
      </div>
    </div>
  )
}

export default function BmStats() {
  const [status, setStatus] = useState<Status | null>(null)
  const [failed, setFailed] = useState(false)
  const [needsLogin, setNeedsLogin] = useState(false)
  const [view, setView] = useState<'status' | 'admin'>('status')
  const [more, setMore] = useState<MoreSection | null>(null)
  const [dayMetric, setDayMetric] = useState<DayMetric>('requests')

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/bmstats', { cache: 'no-store' })
      if (res.status === 401) {
        setNeedsLogin(true)
        setStatus(null)
        return
      }
      if (!res.ok) throw new Error(String(res.status))
      setStatus((await res.json()) as Status)
      setNeedsLogin(false)
      setFailed(false)
    } catch {
      setFailed(true)
    }
  }, [])

  useEffect(() => {
    if (needsLogin) return
    load()
    const timer = setInterval(load, REFRESH_MS)
    return () => clearInterval(timer)
  }, [load, needsLogin])

  const logout = async () => {
    await fetch('/api/bmstats/logout', { method: 'POST' }).catch(() => {})
    setStatus(null)
    setNeedsLogin(true)
  }

  if (needsLogin) return <LoginForm onLoggedIn={() => setNeedsLogin(false)} />

  if (!status) {
    return <p className="bms-note" role="status">{failed ? 'Could not load the server status.' : 'Loading…'}</p>
  }

  const { cpu, memory, disk, worker, bat, pages, visitors, latency, restarts, playerCache } = status
  const highs = status.highs ?? {}
  const history = status.history ?? []
  const { site, browser, bwf, bwfLatency, outages } = status
  const nowMs = new Date(status.generatedAt).getTime()
  const lasted = (start: string, end: string | null) =>
    duration(Math.max(0, Math.round(((end ? new Date(end).getTime() : nowMs) - new Date(start).getTime()) / 1000)))
  // A day gets a down-time figure only from the day tracking began.
  const downOn = (day: string): number | undefined =>
    outages?.since && day >= dayOfBangkok(outages.since) ? outages.downMinutes[day] ?? 0 : undefined
  const diskEntries = status.diskEntries ?? []
  const memoryLimit = status.memoryLimitBytes ?? null
  const VISITORS = (
    <>
      <Card title="Visitors">
        <div className="bms-grid">
          <Tile label="Online now" value={num(visitors.online)} />
          <Tile label="Peak today" value={num(visitors.peak)} note={visitors.peakAt ? `at ${clock(visitors.peakAt)}` : undefined} high={highs.peakOnline} highWithTime />
          <Tile label="Users today" value={num(visitors.users)} high={highs.usersDay} />
        </div>
        {visitors.platforms && visitors.platforms.length > 0 && (
          <>
            <h3 className="bms-subtitle">Today&apos;s users by device</h3>
            <PlatformDonut platforms={visitors.platforms} />
            <p className="bms-note">
              Each of today&apos;s {num(visitors.users)} users, by the operating system their browser reported when
              they were first seen. An iPad claims to be a Mac, so it is told apart by the touch points its browser
              reports. Unknown is a user whose browser we could not place, or who was last seen before devices were
              being recorded.
            </p>
          </>
        )}
        <h3 className="bms-subtitle">Online now</h3>
        {!visitors.onlineIds || visitors.onlineIds.length === 0 ? (
          <p className="bms-note">Nobody online.</p>
        ) : (
          <>
            <table className="bms-table">
              <thead>
                <tr>
                  <th scope="col" className="bms-th">Visitor ID</th>
                  <td className="bms-th">Device</td>
                  <td className="bms-th">Last seen</td>
                </tr>
              </thead>
              <tbody>
                {visitors.onlineIds.map(({ id, lastSeenAt, platform }) => (
                  <tr key={id}>
                    <th scope="row" className="bms-id">{id}</th>
                    <td>{platform || '—'}</td>
                    <td>{ago(status.generatedAt, lastSeenAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {visitors.onlineIds.length < visitors.online && (
              <p className="bms-note">Showing the {visitors.onlineIds.length} most recent of {num(visitors.online)}.</p>
            )}
            <p className="bms-note">
              The ID is the one each browser sends to PostHog. A visitor stays listed for two minutes after their last ping.
            </p>
          </>
        )}
      </Card>

    </>
  )
  const SITE = (
    <>
      {site && (
        <Card title="Site requests">
          <p className="bms-note">
            What visitors&apos; pages ask this server for: schedules, brackets, players and so on. This is how fast the
            site feels to them. Heartbeats and this page are left out.
          </p>
          <div className="bms-grid">
            <Tile label="Past 60 minutes" value={num(site.count)} note={`${num(site.today)} today`} />
            <Tile label="Typical" value={millis(site.medianMs)} note="half of requests were faster" />
            <Tile label="Slowest 5%" value={millis(site.p95Ms)} note={`${num(site.slow)} took over 3 seconds`} />
            <Tile label="Errors" value={num(site.errors)} note={`${num(site.errorsToday)} today · server errors only`} />
          </div>
          {site.byRoute.length > 0 && (
            <>
              <h3 className="bms-subtitle">By type</h3>
              <div className="bms-scroll">
                <table className="bms-table bms-routes">
                  <thead>
                    <tr>
                      <th scope="col" className="bms-th">Request</th>
                      <td className="bms-th">Today</td>
                      <td className="bms-th">Past 60 min</td>
                      <td className="bms-th">Typical</td>
                      <td className="bms-th">Slowest 5%</td>
                      <td className="bms-th">Errors</td>
                    </tr>
                  </thead>
                  <tbody>
                    {site.byRoute.map((r) => (
                      <tr key={r.route}>
                        <th scope="row">{r.route}</th>
                        <td>{r.today === undefined ? '–' : num(r.today)}</td>
                        <td>{num(r.count)}</td>
                        <td>{millis(r.medianMs)}</td>
                        <td>{millis(r.p95Ms)}</td>
                        <td>{num(r.errors)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="bms-note">
                Today is midnight to midnight, {bat.day}. Typical, slowest 5% and errors are for the past 60 minutes.
              </p>
            </>
          )}
          {site.countries && site.countries.length > 0 && (
            <>
              <h3 className="bms-subtitle">By country</h3>
              <CountryDonut countries={site.countries} />
              <p className="bms-note">
                Where today&apos;s requests came from, as Cloudflare reports each visitor&apos;s country. This server is
                the app calling itself for its background jobs; LAN is a device on the local network; Not through
                Cloudflare is anyone else who reached the server directly. Every request is also written to the access
                log with its address, kept for 14 days.
              </p>
            </>
          )}
        </Card>
      )}

    </>
  )
  const PAGES = (
    <>
      {pages && (
        <Card title="Page loads">
          <p className="bms-note">
            Each time a browser loads a page of the site. This is what PostHog calls a page view, so the two should be
            close. Moving between tournaments, days and tabs inside a page is not a page load.
          </p>
          <div className="bms-grid">
            <Tile label="Today" value={num(pages.today)} note={`since midnight, ${pages.day}`} high={highs.pagesDay} />
            <Tile label="Past 60 minutes" value={num(pages.lastHour)} note={`${num(pages.perMinute[pages.perMinute.length - 1])} in the current minute`} high={highs.pagesHour} highWithTime />
            <Tile
              label="Per user today"
              value={visitors.users > 0 ? (pages.today / visitors.users).toFixed(1) : '–'}
              note="page loads ÷ users today"
            />
          </div>
          <h3 className="bms-subtitle">Per minute, past 60 minutes</h3>
          <MinuteChart perMinute={pages.perMinute} generatedAt={status.generatedAt} noun="page load" label="Page loads" />
          <h3 className="bms-subtitle">Today by page</h3>
          {pages.byKind.length === 0 ? (
            <p className="bms-note">No page loads counted yet today.</p>
          ) : (
            <table className="bms-table">
              <tbody>
                {pages.byKind.map(({ kind, count }) => (
                  <tr key={kind}>
                    <th scope="row">{kind}</th>
                    <td>{num(count)}</td>
                    <td className="bms-share">{Math.round((count / pages.today) * 100)}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      )}

    </>
  )
  const PUSH = (
    <>
      {status.push && (
        <Card title="Match alerts">
          <p className="bms-note">
            Sent today: <b>{num(status.push.sentToday)}</b> · failed: <b>{num(status.push.failedToday)}</b> · devices
            removed as gone: <b>{num(status.push.goneToday)}</b>.
          </p>
          {status.push.devices && status.push.devices.length === 0 && (
            <p className="bms-note">No device is following a player or a club.</p>
          )}
          {status.push.devices && status.push.devices.length > 0 && (
            <>
              <div className="bms-scroll">
                <table className="bms-table bms-history">
                  <thead>
                    <tr>
                      <th scope="col" className="bms-th">Device</th>
                      <td className="bms-th">OS</td>
                      <td className="bms-th">Browser</td>
                      <td className="bms-th">Last seen</td>
                      <td className="bms-th">Following</td>
                    </tr>
                  </thead>
                  <tbody>
                    {status.push.devices.map((device) => (
                      <tr key={device.id}>
                        <th scope="row"><code>{device.id}</code></th>
                        <td>{device.os || '—'}</td>
                        <td>{device.service}</td>
                        <td>
                          {dayOfBangkok(device.lastSeenAt) === dayOfBangkok(status.generatedAt)
                            ? clock(device.lastSeenAt)
                            : dateOf(device.lastSeenAt, true)}
                        </td>
                        <td>
                          {device.follows.length === 0 && !device.site ? (
                            <span className="bms-note">nothing</span>
                          ) : (
                            <>
                              {device.follows.map((follow) => (
                                <div key={`${follow.kind}|${follow.tournamentId}|${follow.playerId || follow.name}`}>
                                  {follow.name}
                                  {follow.playerId ? ` (${follow.playerId})` : ''}
                                  {follow.kind === 'club' ? ' — club' : ''}
                                  {/* Where the follow reaches, then how much it brings. One
                                      written before either was stored reads as what it has
                                      always been: this tournament, every alert. */}
                                  <span className="bms-note">
                                    {' · '}
                                    {follow.scope === 'everywhere' ? 'all tournaments' : follow.tournamentName}
                                    {follow.tier === 'result' ? ' · results only' : ''}
                                  </span>
                                </div>
                              ))}
                              {device.site && <div>site news</div>}
                            </>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {typeof status.push.deviceTotal === 'number' && status.push.deviceTotal > status.push.devices.length && (
                <p className="bms-note">
                  Showing the {num(status.push.devices.length)} most recently seen of{' '}
                  <b>{num(status.push.deviceTotal)}</b> devices.
                </p>
              )}
            </>
          )}
          {status.push.recentSends && status.push.recentSends.length > 0 && (
            <>
              <p className="bms-note"><b>Recent alerts sent</b></p>
              <div className="bms-scroll">
                <table className="bms-table bms-history">
                  <thead>
                    <tr>
                      <th scope="col" className="bms-th">Sent</th>
                      <td className="bms-th">Device</td>
                      <td className="bms-th">Stage</td>
                      <td className="bms-th">Match</td>
                      <td className="bms-th">For</td>
                    </tr>
                  </thead>
                  <tbody>
                    {status.push.recentSends.slice(0, RECENT_SENDS_SHOWN).map((send, i) => (
                      <tr key={`${send.at}|${send.device}|${send.match}|${i}`}>
                        <th scope="row">
                          {dayOfBangkok(send.at) === dayOfBangkok(status.generatedAt)
                            ? clock(send.at, true)
                            : dateOf(send.at, true)}
                        </th>
                        <td><code>{send.device}</code></td>
                        <td>
                          {send.stage}
                          {send.result !== 'ok' && <b> · {send.result}</b>}
                        </td>
                        <td>
                          {send.match}
                          <span className="bms-note"> · {send.draw} {send.round}</span>
                        </td>
                        <td>{send.via}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {status.push.recentSends.length > RECENT_SENDS_SHOWN && (
                <p className="bms-note">
                  Showing the latest {num(RECENT_SENDS_SHOWN)} of <b>{num(status.push.recentSends.length)}</b> kept.
                </p>
              )}
            </>
          )}
        </Card>
      )}

    </>
  )
  const HISTORY = (
    <>
      {history.length > 0 && (
        <Card title="Past 30 days">
          <div className="bms-scroll">
            <table className="bms-table bms-history">
              <thead>
                <tr>
                  <th scope="col" className="bms-th">Day</th>
                  <td className="bms-th">Users</td>
                  <td className="bms-th">Peak online</td>
                  <td className="bms-th">Page loads</td>
                  <td className="bms-th" title="Data requests the site answered (schedules, brackets, players…), midnight to midnight">Site requests</td>
                  <td className="bms-th">BAT requests</td>
                  <td className="bms-th">BAT failed</td>
                  <td className="bms-th">BAT down</td>
                  <td className="bms-th">BWF requests</td>
                </tr>
              </thead>
              <tbody>
                {history.map((row) => (
                  <tr key={row.day}>
                    <th scope="row">
                      {dateOf(`${row.day}T12:00:00+07:00`, false)}
                      {row.day === bat.day && <span className="bms-today"> so far</span>}
                    </th>
                    {([row.users, row.peak, row.pages, row.site, row.bat, row.batFailed] as const).map((value, i) => (
                      <td key={i}>{value === undefined ? '–' : num(value)}</td>
                    ))}
                    <td>{downOn(row.day) === undefined ? '–' : `${num(downOn(row.day) as number)} min`}</td>
                    <td>{row.bwf === undefined ? '–' : num(row.bwf)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="bms-note">A dash means that figure was not being counted on that day.</p>
          {visitors.countries && visitors.countries.length > 0 && (
            <>
              <h3 className="bms-subtitle">Today&apos;s users by country</h3>
              <CountryDonut countries={visitors.countries} noun="user" />
              <p className="bms-note">
                Each of today&apos;s {num(visitors.users)} users, by the country Cloudflare reported when they were
                first seen. Unknown is a user seen before their country was being recorded.
              </p>
            </>
          )}
        </Card>
      )}

    </>
  )
  const BATDETAILS = (
    <>
      <Card title="BAT requests today by type">
        {playerCache && (
          <div className="bms-flag">
            <span className="bms-meter-state">
              <span
                className="bms-dot"
                style={{ background: playerCache.failedToday === 0 ? 'var(--win-fg)' : 'var(--red)' }}
                aria-hidden="true"
              />
              {playerCache.failedToday === 0 ? 'OK' : 'Problem'}
            </span>
            <span>
              Player cache failures today: <b>{num(playerCache.failedToday)}</b> of {num(playerCache.writesToday)} saves.
              {playerCache.failedToday === 0
                ? ' It should stay at 0.'
                : ' Players are not being remembered, so they are fetched from BAT again.'}
            </span>
          </div>
        )}
        {bat.byKind.length === 0 ? (
          <p className="bms-note">No requests yet today.</p>
        ) : (
          <table className="bms-table">
            <tbody>
              {bat.byKind.map(({ kind, count }) => (
                <tr key={kind}>
                  <th scope="row">{kind}</th>
                  <td>{num(count)}</td>
                  <td className="bms-share">{Math.round((count / bat.today) * 100)}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      {outages && (
        <Card title="BAT outages">
          {outages.recent.length === 0 ? (
            <p className="bms-note">
              None recorded{outages.since ? ` since tracking began on ${dateOf(outages.since, true)}` : ''}.
            </p>
          ) : (
            <div className="bms-scroll">
              <table className="bms-table bms-history">
                <thead>
                  <tr>
                    <th scope="col" className="bms-th">Started</th>
                    <td className="bms-th">Ended</td>
                    <td className="bms-th">Lasted</td>
                    <td className="bms-th">Failed requests</td>
                    <td className="bms-th">What happened</td>
                  </tr>
                </thead>
                <tbody>
                  {outages.recent.map((outage) => (
                    <tr key={outage.start}>
                      <th scope="row">{dateOf(outage.start, true)}</th>
                      <td>{outage.end ? clock(outage.end) : <span className="bms-today">still down</span>}</td>
                      <td>{lasted(outage.start, outage.end)}</td>
                      <td>{num(outage.failed)}</td>
                      <td>{OUTAGE_LABEL[outage.kind]} ({outage.detail})</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="bms-note">
            An outage is five or more BAT requests failing in a row over at least 30 seconds; it ends at the first of
            three answers in a row. This is BAT as seen from this server, so a break in the server&apos;s own
            connection shows here too.
          </p>
        </Card>
      )}

    </>
  )
  const SERVERDETAILS = (
    <>
      {disk && diskEntries.length > 0 && (
        <Card title="What is using the disk">
            <table className="bms-table">
              <tbody>
                {diskEntries.map(({ name, bytes: size }) => (
                  <tr key={name}>
                    <th scope="row" className="bms-path">{name}</th>
                    <td>{bytes(size)}</td>
                    <td className="bms-share">{Math.round((size / disk.usedBytes) * 100)}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="bms-note">
              The app&apos;s folders and PM2&apos;s logs; the rest of the disk is the operating system. Percentages are of
              the space in use. Measured every ten minutes.
              {highs.diskUsed && ` Most ever used: ${bytes(highs.diskUsed.value)} on ${dateOf(highs.diskUsed.at, false)}.`}
            </p>
        </Card>
      )}
      <Card title="Worker">
        <div className="bms-grid">
          <Tile label="Uptime" value={duration(worker.uptimeSeconds)} note={`started ${clock(worker.startedAt)}`} />
          {memoryLimit ? (
            <Meter
              label="Memory against its limit"
              percent={(worker.rssBytes / memoryLimit) * 100}
              detail={`${bytes(worker.rssBytes)} of ${bytes(memoryLimit)} · peak ${bytes(worker.peakRssBytes)}`}
            />
          ) : (
            <Tile label="Memory" value={bytes(worker.rssBytes)} note={`peak ${bytes(worker.peakRssBytes)} · heap ${bytes(worker.heapUsedBytes)}`} />
          )}
        </div>
        <h3 className="bms-subtitle">Starts today</h3>
        {restarts ? (
          <>
            <div className="bms-grid">
              <Tile label="Deploys and reloads" value={num(restarts.reloads)} note="started on purpose" />
              <Tile label="Memory limit" value={num(restarts.memory)} note="restarted for using too much memory" />
              <Tile label="Crashes" value={num(restarts.crashes)} note="stopped on its own" />
            </div>
            <p className="bms-note">
              {restarts.last
                ? `Last start ${restarts.last.at.slice(11, 16)}: ${RESTART_REASON[restarts.last.reason]}.`
                : 'No starts today; the worker has been running since before midnight.'}
            </p>
            {restarts.events && restarts.events.length > 0 && (
              <ol className="bms-events" aria-label="Starts today, most recent first">
                {[...restarts.events].reverse().map((event, i) => (
                  <li key={`${event.at}-${i}`} className={`bms-event bms-event--${event.reason === 'reload' ? 'planned' : 'problem'}`}>
                    <span className="bms-event-time">{event.at.slice(11, 19)}</span>
                    <span className="bms-event-what">
                      <b>{RESTART_LABEL[event.reason].title}</b>
                      {' — '}
                      {RESTART_LABEL[event.reason].meaning}
                      {event.detail && ` (${event.detail})`}
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </>
        ) : (
          <div className="bms-grid">
            <Tile label="Starts today" value={num(bat.startsToday)} note="times the worker has started since midnight" />
          </div>
        )}
        <p className="bms-note">
          Node {worker.node} · pid {worker.pid}
          {worker.heapLimitBytes ? ` · heap ${bytes(worker.heapUsedBytes)} of a ${bytes(worker.heapLimitBytes)} ceiling` : ''}
        </p>
      </Card>

    </>
  )
  const memPct = (memory.usedBytes / memory.totalBytes) * 100
  const diskPct = disk ? (disk.usedBytes / disk.totalBytes) * 100 : 0
  const serverLevel = level(Math.max(cpu.percent, memPct, diskPct))
  const bwfFailing = (bwf?.failedToday ?? 0) > 0
  const browserUp = !!browser && browser.processes > 0
  const lastMinute = (perMinute: number[]) => num(perMinute[perMinute.length - 1] ?? 0)
  const days = [...history].reverse()

  const header = (
    <header className="bms-header">
      <div className="bms-header-row">
        <h1 className="bms-title">Server status</h1>
        <div className="bms-header-actions">
          <div className="lb-tabs bms-view-tabs" role="tablist" aria-label="Page">
            <button type="button" role="tab" aria-selected={view === 'status'} className={`lb-tab${view === 'status' ? ' lb-active' : ''}`} onClick={() => setView('status')}>Status</button>
            <button type="button" role="tab" aria-selected={view === 'admin'} className={`lb-tab${view === 'admin' ? ' lb-active' : ''}`} onClick={() => setView('admin')}>Announcement &amp; aliases</button>
          </div>
          <button type="button" className="bms-logout" onClick={logout}>Log out</button>
        </div>
      </div>
      <p className="bms-note" role="status">
        {failed
          ? `Not responding — showing figures from ${clock(status.generatedAt, true)}`
          : `Updated ${clock(status.generatedAt, true)} · refreshes every ${REFRESH_MS / 1000}s · Bangkok time`}
      </p>
    </header>
  )

  if (view === 'admin') {
    return (
      <div className="bms bms-wide">
        {header}
        <AnnouncementEditor />
        <AliasEditor />
      </div>
    )
  }

  const MORE: Array<{ id: MoreSection; label: string; body: React.ReactNode }> = [
    { id: 'visitors', label: 'Visitors', body: VISITORS },
    { id: 'site', label: 'Site requests', body: SITE },
    { id: 'pages', label: 'Page loads', body: PAGES },
    { id: 'alerts', label: 'Match alerts', body: PUSH },
    { id: 'history', label: 'Past 30 days', body: HISTORY },
    { id: 'bat', label: 'BAT details', body: BATDETAILS },
    { id: 'server', label: 'Server details', body: SERVERDETAILS },
  ]
  const openMore = MORE.find((m) => m.id === more)

  const DAY_METRICS: Record<DayMetric, { label: string; value: (day: string, row: (typeof history)[number]) => number | undefined }> = {
    requests: { label: 'Requests', value: (_day, row) => row.bat },
    failed: { label: 'Failed', value: (_day, row) => row.batFailed },
    down: { label: 'Minutes down', value: (day) => downOn(day) },
  }

  return (
    <div className="bms bms-wide">
      {header}

      <section className="bms-card bms-systems" aria-label="Systems">
        <SystemRow name="Server" state={serverLevel.label} color={serverLevel.color}>
          <div className="bms-grid bms-row-tiles bms-cols-4">
            <Meter
              label="CPU"
              percent={cpu.percent}
              detail={`${cpu.cores} core${cpu.cores === 1 ? '' : 's'} · load ${cpu.load.map((l) => l.toFixed(2)).join(' / ')}`}
            />
            <Meter label="Memory" percent={memPct} detail={`${bytes(memory.usedBytes)} of ${bytes(memory.totalBytes)} used`} />
            {disk && <Meter label="Disk" percent={diskPct} detail={`${bytes(disk.usedBytes)} of ${bytes(disk.totalBytes)} used`} />}
            {memoryLimit ? (
              <Meter
                label="Worker memory"
                percent={(worker.rssBytes / memoryLimit) * 100}
                detail={`${bytes(worker.rssBytes)} of ${bytes(memoryLimit)} · up ${duration(worker.uptimeSeconds)}`}
              />
            ) : (
              <Tile label="Worker" value={bytes(worker.rssBytes)} note={`up ${duration(worker.uptimeSeconds)} · peak ${bytes(worker.peakRssBytes)}`} />
            )}
          </div>
        </SystemRow>

        <SystemRow
          name="BAT"
          state={outages?.current ? 'Down' : 'Answering'}
          color={outages?.current ? 'var(--red)' : 'var(--win-fg)'}
          help="Every request this server makes to the BAT site. Down means an outage: five or more requests failing in a row over at least 30 seconds."
        >
          {outages?.current && (
            <p className="bms-flag">
              BAT has been down since <b>{clock(outages.current.start)}</b> ({lasted(outages.current.start, null)}).
              {' '}{OUTAGE_LABEL[outages.current.kind]}; <b>{num(outages.current.failed)}</b> requests have failed.
              Visitors are seeing saved copies.
            </p>
          )}
          <div className="bms-row-split">
            <div className="bms-grid bms-row-tiles bms-cols-3">
              <Tile label="Today" value={num(bat.today)} note="since midnight" high={highs.batDay} />
              <Tile label="Past 60 minutes" value={num(bat.lastHour)} note={`${lastMinute(bat.perMinute)} in the current minute`} high={highs.batHour} highWithTime />
              <Tile label="Failed today" value={num(bat.failedToday)} note="errors and non-200" high={highs.batFailedDay} />
              {latency && <Tile label="Typical answer" value={millis(latency.medianMs)} note="half were faster" />}
              {latency && <Tile label="Slowest 5%" value={millis(latency.p95Ms)} note={`slowest ${millis(latency.maxMs)}`} />}
              {latency && <Tile label="Over 5 seconds" value={num(latency.slow)} note={`of ${num(latency.count)} request${latency.count === 1 ? '' : 's'}`} />}
            </div>
            <div className="bms-tone-bat">
              {bat.perHalfHour
                ? <DayChartBySlot perHalfHour={bat.perHalfHour} total={bat.today} generatedAt={status.generatedAt} label="Requests to BAT" />
                : <MinuteChart perMinute={bat.perMinute} generatedAt={status.generatedAt} noun="request" label="Requests to BAT" />}
            </div>
          </div>
        </SystemRow>

        <SystemRow
          name="BWF"
          state={bwf ? (bwfFailing ? 'Failing' : 'No failures') : 'No data'}
          color={!bwf ? 'var(--muted)' : bwfFailing ? 'var(--red)' : 'var(--win-fg)'}
          help="Requests the headless browser makes to the BWF API. BWF has no outage tracking, so the status only says whether any request failed today. The browser's memory and CPU are not in the worker's."
        >
          <div className="bms-row-split">
            <div className="bms-grid bms-row-tiles bms-cols-3">
              <Tile label="Today" value={bwf ? num(bwf.today) : '–'} note="since midnight" high={highs.bwfDay} />
              <Tile label="Past 60 minutes" value={bwf ? num(bwf.lastHour) : '–'} note={bwf?.perMinute ? `${lastMinute(bwf.perMinute)} in the current minute` : undefined} high={highs.bwfHour} highWithTime />
              <Tile label="Failed today" value={bwf ? num(bwf.failedToday) : '–'} note="error answers after retrying" high={highs.bwfFailedDay} />
              {bwfLatency && <Tile label="Typical answer" value={millis(bwfLatency.medianMs)} note="half were faster" />}
              {bwfLatency && <Tile label="Slowest 5%" value={millis(bwfLatency.p95Ms)} note={`slowest ${millis(bwfLatency.maxMs)}`} />}
              {bwfLatency && <Tile label="Over 5 seconds" value={num(bwfLatency.slow)} note={`of ${num(bwfLatency.count)} request${bwfLatency.count === 1 ? '' : 's'}`} />}
              {browser !== undefined && (
                <>
                  <Tile label="Browser memory" value={browserUp ? bytes(browser!.rssBytes) : '–'} note="added up over its processes" />
                  <Tile label="Browser CPU" value={browserUp ? `${Math.round(browser!.cpuPercent)}%` : '–'} note="of one core, right now" />
                  <Tile label="Processes" value={num(browser?.processes ?? 0)} note={browserUp ? 'running' : 'not running'} />
                </>
              )}
            </div>
            <div className="bms-tone-bwf">
              {bwf?.perHalfHour
                ? <DayChartBySlot perHalfHour={bwf.perHalfHour} total={bwf.today} generatedAt={status.generatedAt} label="Requests to BWF" />
                : bwf?.perMinute
                  ? <MinuteChart perMinute={bwf.perMinute} generatedAt={status.generatedAt} noun="request" label="Requests to BWF" />
                  : null}
            </div>
          </div>
        </SystemRow>
      </section>

      <div className="bms-trend">
        {days.length > 0 && (
          <section className="bms-card">
            <div className="bms-card-head">
              <h2 className="bms-card-title">BAT, past 30 days</h2>
              <div className="pp-time-tabs" role="tablist" aria-label="Figure">
                {(Object.keys(DAY_METRICS) as DayMetric[]).map((m) => (
                  <button
                    key={m}
                    type="button"
                    role="tab"
                    aria-selected={dayMetric === m}
                    className={`pp-time-tab${dayMetric === m ? ' active' : ''}`}
                    onClick={() => setDayMetric(m)}
                  >
                    {DAY_METRICS[m].label}
                  </button>
                ))}
              </div>
            </div>
            <DayChart
              rows={days.map((row) => ({ day: row.day, value: DAY_METRICS[dayMetric].value(row.day, row) }))}
              label={`BAT ${DAY_METRICS[dayMetric].label.toLowerCase()} per day`}
            />
          </section>
        )}
        {outages && (
          <section className="bms-card">
            <div className="bms-card-head">
              <h2 className="bms-card-title">Recent BAT outages</h2>
            </div>
            {outages.recent.length === 0 ? (
              <p className="bms-note">
                None recorded{outages.since ? ` since tracking began on ${dateOf(outages.since, true)}` : ''}.
              </p>
            ) : (
              <div className="bms-scroll">
                <table className="bms-table">
                  <thead>
                    <tr>
                      <th scope="col" className="bms-th">Started</th>
                      <td className="bms-th">Ended</td>
                      <td className="bms-th">Lasted</td>
                      <td className="bms-th">Failed</td>
                    </tr>
                  </thead>
                  <tbody>
                    {outages.recent.slice(0, RECENT_OUTAGES_SHOWN).map((outage) => (
                      <tr key={outage.start}>
                        <th scope="row">{dateOf(outage.start, true)}</th>
                        <td>{outage.end ? clock(outage.end) : <span className="bms-today">still down</span>}</td>
                        <td>{lasted(outage.start, outage.end)}</td>
                        <td>{num(outage.failed)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}
      </div>

      <div className="lb-tabs bms-more-tabs" role="tablist" aria-label="More">
        {MORE.map((m) => (
          <button
            key={m.id}
            type="button"
            role="tab"
            aria-selected={more === m.id}
            className={`lb-tab${more === m.id ? ' lb-active' : ''}`}
            onClick={() => setMore(more === m.id ? null : m.id)}
          >
            {m.label}
          </button>
        ))}
      </div>
      {openMore && <div className="bms bms-more" role="tabpanel" aria-label={openMore.label}>{openMore.body}</div>}
    </div>
  )
}
