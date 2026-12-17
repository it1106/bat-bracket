import { parseTournamentsTxt } from '@/lib/tournaments-txt'
import { readTournamentsTxt } from '@/lib/tournaments-txt-files'

/** Whether a tournament is on the deny list (`# deny` / `# deny-name` in
 *  public/tournaments.txt). Patterns are pre-lowercased by the parser. */
export function isDenied(
  id: string,
  name: string | undefined,
  denySet: ReadonlySet<string>,
  denyNamePatterns: readonly string[] = [],
): boolean {
  if (denySet.has(id.toUpperCase())) return true
  const folded = (name ?? '').toLowerCase()
  return denyNamePatterns.some((p) => folded.includes(p))
}

export type ExclusionCheck = (id: string | null | undefined, name?: string) => boolean

/** Reads the deny list once and returns a check against it, for data built
 *  outside the tournament list (player index, match DB, live schedule). An
 *  unreadable list excludes nothing, so it never stops a build. */
export function loadExclusions(): ExclusionCheck {
  try {
    const { denySet, denyNamePatterns } = parseTournamentsTxt(readTournamentsTxt())
    return (id, name) => isDenied(id ?? '', name, denySet, denyNamePatterns)
  } catch (err) {
    console.warn('[exclusions] tournaments.txt unreadable:', err instanceof Error ? err.message : err)
    return () => false
  }
}
