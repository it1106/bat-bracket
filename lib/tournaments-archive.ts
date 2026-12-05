// Pure helpers for `npm run archive-done` (scripts/archive-done.ts): move the
// `[done]` lines of public/tournaments.txt into public/tournaments-archive/,
// one file per provider and year. Comments, `# deny` / `# level` directives
// and live entries stay where they are.

const DONE_RE = /\[done\]\s*$/

/** Year a tournament line belongs to, from its name or BWF URL slug: a
 *  Gregorian 20xx or a Thai Buddhist-era 25xx (converted). The numeric id in
 *  a BWF URL (`/tournament/5413/`) is not a year. */
export function yearFromText(text: string): string | null {
  const scrubbed = text.replace(/\/tournament\/\d+\//, '/tournament/_/')
  const m = /(?<!\d)(20\d{2}|25\d{2})(?!\d)/.exec(scrubbed)
  if (!m) return null
  const y = Number(m[1])
  return String(y >= 2500 ? y - 543 : y)
}

/** Archive file for one `[done]` line. `startDateOf` gives the tournament's
 *  known start date (from the meta cache or the BWF sidecar), which wins over
 *  a year in the name. */
export function archiveFileFor(line: string, startDateOf: (line: string) => string | null): string {
  const provider = line.startsWith('@bwf') ? 'bwf' : 'bat'
  const iso = startDateOf(line)
  const year = (iso && /^\d{4}/.test(iso) ? iso.slice(0, 4) : null) ?? yearFromText(line) ?? 'undated'
  return `${provider}-${year}.txt`
}

export function splitDoneLines(
  text: string,
  startDateOf: (line: string) => string | null,
): { kept: string; moved: Map<string, string[]> } {
  const kept: string[] = []
  const moved = new Map<string, string[]>()
  for (const raw of text.split('\n')) {
    const l = raw.trim()
    if (l.length === 0 || l.startsWith('#') || !DONE_RE.test(l)) { kept.push(raw); continue }
    const file = archiveFileFor(l, startDateOf)
    const list = moved.get(file) ?? []
    list.push(l)
    moved.set(file, list)
  }
  // Don't leave runs of blank lines where whole blocks moved out.
  const out = kept.join('\n').replace(/\n{3,}/g, '\n\n')
  return { kept: out, moved }
}
