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
