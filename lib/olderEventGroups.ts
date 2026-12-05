import type { TournamentInfo } from '@/lib/types'

export interface OlderEventGroup {
  /** Optgroup label, e.g. "BAT 2026" — just "BAT" for undated entries. */
  label: string
  items: TournamentInfo[]
}

/** Split the dropdown's "older events" into one group per provider and start
 *  year: newest year first, BAT before BWF within a year, undated last. Entries keep their
 *  incoming order inside a group (the API already sorts done ones newest
 *  first). */
export function groupOlderEvents(events: TournamentInfo[]): OlderEventGroup[] {
  const byKey = new Map<string, OlderEventGroup & { provider: string; year: string }>()
  for (const e of events) {
    const provider = e.provider === 'bwf' ? 'BWF' : 'BAT'
    const year = e.startDateIso?.slice(0, 4) ?? ''
    const key = `${provider}|${year}`
    let g = byKey.get(key)
    if (!g) {
      g = { provider, year, label: year ? `${provider} ${year}` : provider, items: [] }
      byKey.set(key, g)
    }
    g.items.push(e)
  }
  return Array.from(byKey.values())
    .sort((a, b) =>
      (a.year === '' ? 1 : 0) - (b.year === '' ? 1 : 0)
      || b.year.localeCompare(a.year)
      || a.provider.localeCompare(b.provider))
    .map(({ label, items }) => ({ label, items }))
}
