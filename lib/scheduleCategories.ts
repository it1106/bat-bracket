import type { MatchEntry, MatchScheduleGroup } from '@/lib/types'

const AGE_RE = /\b(U\d{1,2})\b/i
const OPEN_RE = /\b(open|general|senior)\b|ประชาชน|ทั่วไป/i

/** Extract a concise category tag (e.g. "U15", "U17", "Open") from a match's draw name. */
export function matchCategoryOf(m: Pick<MatchEntry, 'draw' | 'eventName'>): string | null {
  const source = `${m.eventName ?? ''} ${m.draw ?? ''}`
  const age = source.match(AGE_RE)
  if (age) return age[1].toUpperCase()
  if (OPEN_RE.test(source)) return 'Open'
  return null
}

/** Collect all distinct categories present across the day's schedule groups,
 *  sorted naturally (U9, U11, U13, U15, U17, U19, U21, U23, Open). */
export function collectScheduleCategories(groups: MatchScheduleGroup[]): string[] {
  const found = new Set<string>()
  for (const g of groups) {
    for (const m of g.matches) {
      const cat = matchCategoryOf(m)
      if (cat) found.add(cat)
    }
  }
  return Array.from(found).sort((a, b) => {
    const aNum = a.startsWith('U') ? parseInt(a.slice(1), 10) : 999
    const bNum = b.startsWith('U') ? parseInt(b.slice(1), 10) : 999
    return aNum - bNum || a.localeCompare(b)
  })
}

export function matchInCategory(m: Pick<MatchEntry, 'draw' | 'eventName'>, category: string): boolean {
  if (!category) return true
  return matchCategoryOf(m) === category
}

/** The five event types, in the order the filter shows them. BWF's MS/WS/MD/WD
 *  are the same events as BAT's BS/GS/BD/GD, so both map to the BAT codes. */
export const DISCIPLINES = ['BS', 'BD', 'GS', 'GD', 'XD'] as const
export type ScheduleDiscipline = (typeof DISCIPLINES)[number]

const CODE_TO_DISCIPLINE: Record<string, ScheduleDiscipline> = {
  BS: 'BS', MS: 'BS', GS: 'GS', WS: 'GS', BD: 'BD', MD: 'BD', GD: 'GD', WD: 'GD', XD: 'XD',
}
// A leading code not followed by another letter: "BS U15", "MS-U17", "MS15-1", "MS Pro1".
const CODE_RE = /^\s*(BS|MS|GS|WS|BD|MD|GD|WD|XD)(?![A-Za-z])/i
const THAI: [RegExp, ScheduleDiscipline][] = [
  [/คู่ผสม/, 'XD'],
  [/ชายเดี่ยว/, 'BS'],
  [/หญิงเดี่ยว/, 'GS'],
  [/ชายคู่/, 'BD'],
  [/หญิงคู่/, 'GD'],
]
const ENGLISH_RE = /\b(men|boy|women|girl|mixed)(?:'?s|s'?)?\s+(singles?|doubles?)\b/i

function disciplineFromLabel(label: string | undefined): ScheduleDiscipline | null {
  if (!label) return null
  const code = label.match(CODE_RE)
  if (code) return CODE_TO_DISCIPLINE[code[1].toUpperCase()]
  for (const [re, d] of THAI) if (re.test(label)) return d
  const en = label.match(ENGLISH_RE)
  if (en) {
    const who = en[1].toLowerCase()
    const doubles = en[2].toLowerCase().startsWith('d')
    if (who === 'mixed') return doubles ? 'XD' : null
    const male = who === 'men' || who === 'boy'
    return male ? (doubles ? 'BD' : 'BS') : (doubles ? 'GD' : 'GS')
  }
  return null
}

/** The event type of a match (BS/BD/GS/GD/XD), from its event name or draw name. */
export function matchDisciplineOf(m: Pick<MatchEntry, 'draw' | 'eventName'>): ScheduleDiscipline | null {
  return disciplineFromLabel(m.eventName) ?? disciplineFromLabel(m.draw)
}

/** The event types present across the day's schedule groups, in DISCIPLINES order. */
export function collectScheduleDisciplines(groups: MatchScheduleGroup[]): ScheduleDiscipline[] {
  const found = new Set<ScheduleDiscipline>()
  for (const g of groups) for (const m of g.matches) {
    const d = matchDisciplineOf(m)
    if (d) found.add(d)
  }
  return DISCIPLINES.filter((d) => found.has(d))
}

export function matchInDiscipline(m: Pick<MatchEntry, 'draw' | 'eventName'>, discipline: string): boolean {
  if (!discipline) return true
  return matchDisciplineOf(m) === discipline
}
