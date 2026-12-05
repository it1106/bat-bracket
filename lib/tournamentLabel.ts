import type { TournamentInfo } from '@/lib/types'

/** "12 Nov" (or "12 พ.ย." in Thai) for a YYYY-MM-DD date; null if malformed.
 *  No year: the dropdown's older groups already carry it, and the rest are
 *  within weeks of today. */
function shortDate(iso: string, lang: 'en' | 'th'): string | null {
  if (!/^\d{4}-\d{2}-\d{2}/.test(iso)) return null
  const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`)
  if (Number.isNaN(d.getTime())) return null
  return d.toLocaleDateString(lang === 'th' ? 'th-TH' : 'en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short' })
}

/** Tournament dropdown label: start date, name, and BAT level when known,
 *  e.g. "12 Nov · Open (L5)". */
export function tournamentLabel(tn: TournamentInfo, lang: 'en' | 'th'): string {
  const name = tn.level && tn.level > 0 ? `${tn.name} (L${tn.level})` : tn.name
  const date = tn.startDateIso ? shortDate(tn.startDateIso, lang) : null
  return date ? `${date} · ${name}` : name
}
