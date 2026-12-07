// What a match that hasn't been played yet can say about itself: when it
// starts, which court it is on, and where it sits in that court's queue.
//
// The two providers word this differently. BAT's scheduledTime is already a
// label from its own calendar ("ศ. 15/5/2569 10:30"), while BWF sends a
// machine timestamp ("2026-11-05 12:00:00") that has to be cut down before it
// can sit in a narrow column. The court and the queue position live in the
// same fields for both, so everything here reads the data, not the provider.

import type { Lang } from '@/lib/i18n'

const THAI_WEEKDAYS: Record<string, string> = {
  'อา.': 'Sun',
  'จ.': 'Mon',
  'อ.': 'Tue',
  'พ.': 'Wed',
  'พฤ.': 'Thu',
  'ศ.': 'Fri',
  'ส.': 'Sat',
}

const MONTHS_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** A readable day and time. An ISO timestamp becomes "DD/MM/YY HH:MM";
 *  BAT's Thai/Buddhist-Era label ("ศ. 15/5/2569 10:30") is localized to
 *  English weekday + CE year when lang === 'en' and kept as-is for Thai. */
export function formatMatchTime(raw: string, lang?: Lang): string {
  const iso = raw.match(/(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/)
  if (iso) {
    const [, yyyy, mm, dd, hh, mi] = iso
    return `${dd}/${mm}/${yyyy.slice(2)} ${hh}:${mi}`
  }
  if (lang === 'en') {
    const bat = raw.trim().match(/^(อา\.|จ\.|อ\.|พ\.|พฤ\.|ศ\.|ส\.)\s+(\d{1,2})\/(\d{1,2})\/(\d{4})(.*)$/)
    if (bat) {
      const [, wd, dd, mm, yyyyStr, rest] = bat
      const yearNum = Number(yyyyStr)
      const ceYear = yearNum >= 2400 ? yearNum - 543 : yearNum
      return `${THAI_WEEKDAYS[wd] ?? wd} ${dd}/${mm}/${ceYear}${rest}`
    }
  }
  return raw
}

/** Format a ranking publish date (e.g. BAT "1/12/2569" or BWF "12/1/2026")
 *  consistently for the active UI language. */
export function formatPublishDate(raw: string, lang: Lang): string {
  if (lang !== 'en') return raw
  const m = raw.trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/)
  if (!m) return raw
  const d = Number(m[1])
  const mo = Number(m[2])
  const y = Number(m[3])
  // BAT dates use d/m/BE (year >= 2400). Convert to readable CE date in EN mode.
  if (y >= 2400 && mo >= 1 && mo <= 12) {
    return `${d} ${MONTHS_EN[mo - 1]} ${y - 543}`
  }
  return raw
}

type Scheduled = { court?: string; sequenceLabel?: string }

// A source keeps a planned court on a match whose order-of-play line says the
// court is not settled ("Court and time TBA"), so printing it would send a
// player to a court the source itself doesn't stand behind. Only the TBA
// wording about the court hides it: "Followed by", "Not before 2:00 PM" and
// "Starting at 10:00 AM" are real assignments, and a "Time TBA" line keeps
// its court. Same rule as the bracket's courtIsTba.
export function courtIsTba(label: string | undefined): boolean {
  if (!label) return false
  return /court/i.test(label) && /\bTBA\b/i.test(label)
}

/** The court to show for an upcoming match, or '' when there is none to
 *  stand behind. BAT writes "Now playing" in this field for a match it has
 *  put on court without naming which, so that is not a court either. */
export function upcomingCourt(m: Scheduled): string {
  const court = (m.court ?? '').trim()
  if (!court || /^now\s*playing$/i.test(court)) return ''
  return courtIsTba(m.sequenceLabel) ? '' : court
}

/** The match's position in its court's queue — the number both providers
 *  print as "6. Followed by" — or '' when there is no court to queue on. */
export function upcomingMatchNo(m: Scheduled): string {
  if (!upcomingCourt(m)) return ''
  const n = (m.sequenceLabel ?? '').match(/^\s*(\d+)\./)
  return n ? n[1] : ''
}
