import { promises as fs } from 'fs'
import path from 'path'
import type { DiscoveryStore } from './discovery-store'
import type { TournamentInfo } from './types'
import { NEWS_WINDOW_MS, type NewTournament } from './tournament-news'

// When each tournament listed by hand in public/tournaments.txt first appeared
// in the dropdown, so the news pop-up can announce it like a discovered one.
// tournaments.txt carries no dates, so the site notes the first time it serves
// each entry. A BWF line counts once its sidecar entry resolves, since only
// then does it show in the dropdown.
//
// The first write is a silent baseline: every entry listed at that moment is
// recorded with an empty time and never announced, so the deploy that brings
// this in does not announce the whole list.
//
// Lives in .cache/manual-tournaments-seen.json, outside Git. Any worker may
// write it; the entry for a tournament is only ever added, and its id is the
// tournament's own, so two workers racing differ at most by a few ms.

export interface ManualSeen {
  version: 1
  /** Upper-case tournament id → ISO time first served, or '' for the baseline. */
  seen: Record<string, string>
}

const FILE_PATH = () => path.join(process.cwd(), '.cache', 'manual-tournaments-seen.json')

/** Records manual entries not seen before. `prev` null means no file yet: the
 *  baseline. Returns null when nothing changed. Pure. */
export function noteManualEntries(
  prev: ManualSeen | null,
  manualEntries: readonly TournamentInfo[],
  nowIso: string,
): ManualSeen | null {
  const seen: Record<string, string> = { ...(prev?.seen ?? {}) }
  let changed = prev === null
  for (const e of manualEntries) {
    const id = e.id.toUpperCase()
    if (id in seen) continue
    seen[id] = prev === null ? '' : nowIso
    changed = true
  }
  return changed ? { version: 1, seen } : null
}

/** Manual tournaments first served within the news window, still shown in the
 *  dropdown and not done, named as the dropdown names them. One the discovery
 *  cycle already put in the dropdown is left to that path, so it is neither
 *  announced twice nor announced as new when it was already listed. Pure. */
export function recentlyAddedManual(
  seen: ManualSeen,
  visible: readonly TournamentInfo[],
  discovered: DiscoveryStore,
  now: number,
): NewTournament[] {
  const shown = new Map(visible.map((t) => [t.id.toUpperCase(), t]))
  const listedByDiscovery = new Set(
    discovered.entries.filter((e) => e.hasBracket).map((e) => e.id.toUpperCase()),
  )
  const out: NewTournament[] = []
  for (const [id, addedAt] of Object.entries(seen.seen)) {
    if (!addedAt || listedByDiscovery.has(id)) continue
    const at = Date.parse(addedAt)
    if (!Number.isFinite(at) || at > now || now - at > NEWS_WINDOW_MS) continue
    const t = shown.get(id)
    if (!t || t.done) continue
    out.push({ id: t.id, name: t.name, addedAt })
  }
  return out
}

export async function loadManualSeen(): Promise<ManualSeen | null> {
  try {
    const parsed = JSON.parse(await fs.readFile(FILE_PATH(), 'utf8')) as { version?: unknown; seen?: unknown }
    if (parsed?.version === 1 && parsed.seen && typeof parsed.seen === 'object' && !Array.isArray(parsed.seen)) {
      const seen: Record<string, string> = {}
      for (const [k, v] of Object.entries(parsed.seen as Record<string, unknown>)) {
        if (typeof v === 'string') seen[k.toUpperCase()] = v
      }
      return { version: 1, seen }
    }
  } catch {}
  return null
}

/** Loads, records the manual entries, saves if anything changed, and returns
 *  the result. Never throws: a file that cannot be written only means nothing
 *  new is announced this time. */
export async function syncManualSeen(manualEntries: readonly TournamentInfo[], now: number): Promise<ManualSeen> {
  const prev = await loadManualSeen()
  const next = noteManualEntries(prev, manualEntries, new Date(now).toISOString())
  if (!next) return prev ?? { version: 1, seen: {} }
  const file = FILE_PATH()
  const tmp = `${file}.${process.pid}.tmp`
  try {
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(tmp, JSON.stringify(next, null, 1), 'utf8')
    await fs.rename(tmp, file)
  } catch (err) {
    console.warn('[manual-news] write failed:', err instanceof Error ? err.message : err)
    await fs.unlink(tmp).catch(() => {})
  }
  return next
}
