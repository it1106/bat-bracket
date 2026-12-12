import type { TournamentSpan } from './timeline-tournaments'

// The one-sentence summary at the top of /bmstats: whether anything needs
// attention, what is on, and today's headline figures. Pure, so the page and
// the tests build the same sentence.

export interface SummaryInput {
  /** Today in Bangkok, YYYY-MM-DD. */
  today: string
  users: number
  bat: { today: number; failedToday: number; down: boolean }
  bwfFailedToday: number
  /** Server meters as shown on the page, by the name used in the sentence. */
  meters: Array<{ name: string; percent: number }>
  tournaments: TournamentSpan[]
}

/** Plain text and bold runs, in order. */
export type SummaryPart = string | { b: string }

export interface Summary {
  tone: 'ok' | 'watch' | 'problem'
  parts: SummaryPart[]
}

// Same bands as the page's meters.
const HIGH = 75
const CRITICAL = 90

const fmt = (n: number) => n.toLocaleString('en-US')
const dayIndex = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1

function list(items: string[]): string {
  if (items.length <= 1) return items.join('')
  return `${items.slice(0, -1).join(', ')}, and ${items[items.length - 1]}`
}

export function summarize(input: SummaryInput): Summary {
  const { today, users, bat, bwfFailedToday, meters, tournaments } = input
  const watch: string[] = []
  let critical = false
  for (const m of meters) {
    if (m.percent < HIGH) continue
    if (m.percent >= CRITICAL) critical = true
    watch.push(`${m.name} is at ${Math.round(m.percent)}%`)
  }
  if (bwfFailedToday > 0) watch.push(`${fmt(bwfFailedToday)} BWF request${bwfFailedToday === 1 ? '' : 's'} failed today`)
  const tone: Summary['tone'] = bat.down || critical ? 'problem' : watch.length ? 'watch' : 'ok'

  const parts: SummaryPart[] = [{ b: bat.down ? 'BAT is down.' : tone === 'ok' ? 'All normal.' : 'Needs attention.' }, ' ']
  const live = tournaments.filter((t) => t.start <= today && (t.end ?? t.start) >= today)
  live.forEach((t, i) => {
    const of = t.end ? ` of ${dayIndex(t.start, t.end)}` : ''
    parts.push({ b: t.name }, ` is on day ${dayIndex(t.start, today)}${of}`, i === live.length - 1 ? ', ' : '; ')
  })
  parts.push(
    { b: fmt(users) }, ` ${users === 1 ? 'person has' : 'people have'} visited so far, and BAT has answered `,
    { b: fmt(bat.today) }, ' requests with ',
  )
  if (bat.failedToday === 0) parts.push('no failures.')
  else parts.push({ b: fmt(bat.failedToday) }, ' failed.')
  if (watch.length) parts.push(` ${watch.length === 1 ? 'One thing' : 'Things'} to watch: ${list(watch)}.`)
  return { tone, parts }
}
