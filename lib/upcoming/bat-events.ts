/** Parses the Badminton Association of Thailand's events page
 *  (https://badmintonthai.or.th/events/) into upcoming tournaments. */

export type BatEvent = {
  name: string
  /** ISO CE date. */
  startDate: string
  endDate: string
  venue: string
  /** The event's page on badmintonthai.or.th. */
  url: string
  /** Upper-cased bat.tournamentsoftware.com GUID, or null when not linked yet. */
  tournamentId: string | null
  /** Last day to apply (ISO CE); null when the card shows none (not announced,
   *  or entries closed). Undefined when it shows a notice with no readable date. */
  deadline?: string | null
  /** The card links to the draws, programme or results, all published after
   *  entries close, so entries are closed even when no deadline is known. */
  closed?: boolean
}

const MONTHS: Record<string, number> = {
  'ม.ค.': 1, 'ก.พ.': 2, 'มี.ค.': 3, 'เม.ย.': 4, 'พ.ค.': 5, 'มิ.ย.': 6,
  'ก.ค.': 7, 'ส.ค.': 8, 'ก.ย.': 9, 'ต.ค.': 10, 'พ.ย.': 11, 'ธ.ค.': 12,
}
const MON = '(ม\\.ค\\.|ก\\.พ\\.|มี\\.ค\\.|เม\\.ย\\.|พ\\.ค\\.|มิ\\.ย\\.|ก\\.ค\\.|ส\\.ค\\.|ก\\.ย\\.|ต\\.ค\\.|พ\\.ย\\.|ธ\\.ค\\.)'
const RANGE = new RegExp(`^(\\d{1,2})(?:\\s+${MON}(?:\\s+(\\d{4}))?)?\\s*-\\s*(\\d{1,2})\\s+${MON}\\s+(\\d{4})$`)
const SINGLE = new RegExp(`^(\\d{1,2})\\s+${MON}\\s+(\\d{4})$`)

function iso(day: number, month: number, beYear: number): string | null {
  const year = beYear - 543
  const d = new Date(Date.UTC(year, month - 1, day))
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null
  return d.toISOString().slice(0, 10)
}

/** "11 - 15 ธ.ค. 2569", "27 พ.ย. - 2 ธ.ค. 2569", "29 ธ.ค. 2569 - 2 ม.ค. 2570"
 *  or "5 ม.ค. 2570" (Buddhist era) → ISO CE start and end. */
export function parseThaiDateRange(text: string): { startDate: string; endDate: string } | null {
  const s = text.replace(/\s+/g, ' ').trim()
  const single = SINGLE.exec(s)
  if (single) {
    const date = iso(Number(single[1]), MONTHS[single[2]], Number(single[3]))
    return date ? { startDate: date, endDate: date } : null
  }
  const r = RANGE.exec(s)
  if (!r) return null
  const endMonth = MONTHS[r[5]], endYear = Number(r[6])
  const startMonth = r[2] ? MONTHS[r[2]] : endMonth
  const startYear = r[3] ? Number(r[3]) : startMonth > endMonth ? endYear - 1 : endYear
  const startDate = iso(Number(r[1]), startMonth, startYear)
  const endDate = iso(Number(r[4]), endMonth, endYear)
  if (!startDate || !endDate || endDate < startDate) return null
  return { startDate, endDate }
}

export function text(html: string): string {
  return html.replace(/<[^>]*>/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ').trim()
}

const GUID = /bat\.tournamentsoftware\.com\/tournament\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i

/** The card's "รับสมัครถึง 7 ม.ค. 2570" notice. See BatEvent.deadline. */
function cardDeadline(card: string): string | null | undefined {
  const notice = /class="event-countdown[^"]*"[^>]*>([\s\S]*?)<\/div>/.exec(card)
  if (!notice) return null
  const date = /รับสมัคร\s*ถึง\s*(.+)$/.exec(text(notice[1]))
  return (date && parseThaiDateRange(date[1])?.endDate) ?? undefined
}

const AFTER_ENTRIES = /class="event-card__btn[^"]*"[^>]*>\s*(?:สายการแข่งขัน|โปรแกรมการแข่งขัน|สรุปผลการแข่งขัน|จบการแข่งขัน)\s*</

export function parseBatEvents(html: string): BatEvent[] {
  const events: BatEvent[] = []
  const seen = new Set<string>()
  for (const card of html.split(/class="card h-100/).slice(1)) {
    const date = /class="event-card__date"[^>]*>([\s\S]*?)<\/div>/.exec(card)
    const title = /<a class="event-card__title[^"]*" href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(card)
    if (!date || !title) continue
    const range = parseThaiDateRange(text(date[1]))
    const name = text(title[2])
    if (!range || !name) continue
    const location = /class="event-card__location"[^>]*>([\s\S]*?)<\/div>/.exec(card)
    const venue = location ? text(location[1]).replace(/^Badminton Association of Thailand\s*\|\s*/, '') : ''
    const tournamentId = GUID.exec(card)?.[1].toUpperCase() ?? null
    if (tournamentId) {
      if (seen.has(tournamentId)) continue
      seen.add(tournamentId)
    }
    events.push({ name, ...range, venue, url: title[1], tournamentId, deadline: cardDeadline(card), closed: AFTER_ENTRIES.test(card) })
  }
  return events
}
